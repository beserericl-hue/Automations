"""research-step `fact`: one sourced answer for an author's "[Placeholder: verify ...]" note.

It must never hand back a stub the author could mistake for a finding, and it must say plainly when
research is not available.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import pytest
from research_step import main as M


def test_no_question_is_refused() -> None:
    assert "no question" in asyncio.run(M._op_fact({"question": "  "}))["skipped"]


def test_says_plainly_when_research_is_not_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(M, "get_settings", lambda: SimpleNamespace(perplexity_api_key=""))
    assert (
        "not configured" in asyncio.run(M._op_fact({"question": "When was the petition filed?"}))["skipped"]
    )


def test_returns_the_sourced_answer_and_asks_for_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, Any] = {}

    class Router:
        async def complete(self, **kw: Any) -> SimpleNamespace:
            seen.update(kw)
            return SimpleNamespace(text=" Filed in 1996 (Maryland Commission on Indian Affairs). ")

    monkeypatch.setattr(M, "get_settings", lambda: SimpleNamespace(perplexity_api_key="k"))
    monkeypatch.setattr(M, "get_router", lambda service=None: Router())
    out = asyncio.run(M._op_fact({"question": "petition dates", "context": "the commission recommended it"}))
    assert out == {
        "question": "petition dates",
        "answer": "Filed in 1996 (Maryland Commission on Indian Affairs).",
    }
    assert seen["provider"] == "perplexity"
    assert "Never guess" in seen["system"]
    assert "the commission recommended it" in seen["prompt"]


def test_a_refused_key_is_reported_in_plain_words(monkeypatch: pytest.MonkeyPatch) -> None:
    class Router:
        async def complete(self, **_kw: Any) -> SimpleNamespace:
            raise RuntimeError(
                "Client error '401 Unauthorized' for url 'https://api.perplexity.ai/chat/completions'"
            )

    monkeypatch.setattr(M, "get_settings", lambda: SimpleNamespace(perplexity_api_key="bad"))
    monkeypatch.setattr(M, "get_router", lambda service=None: Router())
    out = asyncio.run(M._op_fact({"question": "petition dates"}))
    assert "needs replacing" in out["skipped"]
