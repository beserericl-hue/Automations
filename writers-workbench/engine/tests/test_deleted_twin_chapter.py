"""A deleted chapter keeps its project and its number, so a lookup by those two can find it.

Found in use on The Ossuary, chapter 3: "Run Q/A Check" finished in 49 seconds and no report ever
appeared. It had scored the deleted "The Stray Find" and saved the report there, in the Trash.
Repair reads through the same loader, so it could have rewritten the live chapter from that text.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import library_step.main as lib
import pytest
from chapter_step import main as M

LIVE = "The live chapter."
DEAD = "The chapter in the Trash."


class _Query:
    """Applies eq / neq / is_ for real: a fake that ignores ``is_`` cannot catch this."""

    def __init__(self, rows: list[dict]) -> None:
        self.rows, self.tests, self.patch, self.cap = rows, [], None, None

    def select(self, *_a: Any, **_k: Any) -> _Query:
        return self

    def update(self, patch: dict) -> _Query:
        self.patch = patch
        return self

    def eq(self, col: str, val: Any) -> _Query:
        self.tests.append(lambda r: r.get(col) == val)
        return self

    def neq(self, col: str, val: Any) -> _Query:
        self.tests.append(lambda r: r.get(col) != val)
        return self

    def is_(self, col: str, val: Any) -> _Query:
        self.tests.append(lambda r: r.get(col) is val)
        return self

    def limit(self, n: int) -> _Query:
        self.cap = n
        return self

    def __getattr__(self, _name: str) -> Any:
        return lambda *_a, **_k: self

    async def execute(self) -> Any:
        hit = [r for r in self.rows if all(t(r) for t in self.tests)][: self.cap]
        if self.patch is not None:
            for r in hit:
                r.update(self.patch)
        return SimpleNamespace(data=[dict(r) for r in hit])


class _Db:
    def __init__(self, rows: list[dict]) -> None:
        self.rows = {"published_content_v2": rows}

    def table(self, name: str) -> _Query:
        return _Query(self.rows.setdefault(name, []))


def _chapter(cid: str, text: str, deleted_at: str | None) -> dict:
    return {
        "id": cid,
        "title": "The Soapstone Fish" if deleted_at is None else "The Stray Find",
        "project_id": "p1",
        "user_id": "u1",
        "content_type": "chapter",
        "chapter_number": 3,
        "status": "draft",
        "content_text": text,
        "metadata": {},
        "deleted_at": deleted_at,
    }


@pytest.fixture
def db(monkeypatch: pytest.MonkeyPatch) -> _Db:
    # The deleted row comes first, as it did in the real table.
    fake = _Db([_chapter("dead", DEAD, "2026-12-01T00:00:00Z"), _chapter("live", LIVE, None)])

    async def _client() -> _Db:
        return fake

    settings = SimpleNamespace(supabase_url="https://x", supabase_service_role_key="k")
    monkeypatch.setattr("writer_engine.supabase.client.get_supabase_admin", _client)
    monkeypatch.setattr("writer_engine.config.get_settings", lambda: settings)
    return fake


def _row(db: _Db, cid: str) -> dict:
    return next(r for r in db.rows["published_content_v2"] if r["id"] == cid)


def _save(chapter_number: int) -> dict:
    payload = {"project_id": "p1", "chapter_number": chapter_number, "user_id": "u1"}
    return asyncio.run(M._persist_qa_artifacts(payload, {"dialogue": 0.9}, [], None, LIVE)) or {}


def test_the_text_that_is_checked_is_the_live_chapter(db: _Db) -> None:
    assert asyncio.run(M._load_persisted_chapter("p1", 3)) == LIVE


def test_the_report_is_saved_on_the_live_chapter_only(db: _Db) -> None:
    assert "qa_report_checks" in _save(3)
    assert _row(db, "live")["metadata"].get("qa_report") is not None
    assert _row(db, "dead")["metadata"] == {}


def test_a_review_is_saved_on_the_live_chapter_only(db: _Db) -> None:
    payload = {"project_id": "p1", "chapter_number": 3, "user_id": "u1"}
    asyncio.run(M._persist_review_report(payload, {"checks": []}))
    assert "review_report" in _row(db, "live")["metadata"]
    assert _row(db, "dead")["metadata"] == {}


def test_a_report_with_nowhere_to_go_is_not_called_saved(db: _Db) -> None:
    out = _save(44)
    assert out["persisted"] is False
    assert "chapter 44" in out["error"]


def test_an_unreadable_answer_is_reported_as_a_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _none(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(M, "_score_chapter", _none)
    monkeypatch.setattr(M, "_resolve_project_for_payload", _none)
    out = asyncio.run(M._op_qa({"chapter_text": LIVE, "roster": []}))
    assert out["persist"]["persisted"] is False


def test_the_library_opens_the_live_chapter(db: _Db, monkeypatch: pytest.MonkeyPatch) -> None:
    async def _project(*_a: Any, **_k: Any) -> tuple[str, dict]:
        return "p1", {}

    monkeypatch.setattr("writer_engine.persist_helpers.resolve_project_id", _project)
    found = asyncio.run(lib._resolve_artifact(db, "chapter", "The Ossuary", 3, "u1"))
    assert found is not None
    assert LIVE in found[0]
    assert DEAD not in found[0]
