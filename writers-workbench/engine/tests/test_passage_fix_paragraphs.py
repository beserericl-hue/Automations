"""A suggested rewrite must keep the passage's paragraphs and must actually change it.

Found on a real chapter (The Soapstone Fish, 2026-12-29): four lines of dialogue came back as one
paragraph with the same words in it. Applied, that would have damaged the chapter and fixed nothing.
"""

from __future__ import annotations

import asyncio
import types
from typing import Any

import pytest
from chapter_step import main as M

PASSAGE = (
    '"There is a man at the big creek who has a canoe, and we could be at the beach in two days."\n\n'
    '"No," said the potter.\n\n'
    '"It would be a good deal easier on the back."\n\n'
    '"Nobody would see it. It would be down in the bottom of the boat."'
)
GOOD = (
    '"The man at the big creek has a canoe. Two days, and our feet up all the way."\n\n'
    '"No."\n\n'
    '"Think of your back, then, if you will not think of mine."\n\n'
    '"Down in the bottom of a boat," said the potter, "who would ever see it?"'
)


def flat(text: str) -> str:
    return text.replace("\n\n", " ")


def run(monkeypatch: pytest.MonkeyPatch, *answers: str) -> tuple[dict, list[str]]:
    prompts: list[str] = []
    queue = list(answers)

    async def fake(_router: Any, **k: Any) -> tuple[Any, None]:
        prompts.append(k["prompt"])
        return types.SimpleNamespace(text=queue.pop(0)), None

    monkeypatch.setattr(M, "complete_structured", fake)
    monkeypatch.setattr(M, "get_router", lambda service=None: object())
    return asyncio.run(M._op_suggest_passage_fix({"passage": PASSAGE, "problem": "it dragged"})), prompts


def test_the_same_words_run_together_are_refused_and_asked_for_again(monkeypatch: pytest.MonkeyPatch) -> None:
    out, prompts = run(monkeypatch, flat(PASSAGE), GOOD)
    assert out["ok"] is True and out["text"] == GOOD
    assert "almost unchanged" in prompts[1]


def test_a_real_rewrite_that_loses_the_paragraphs_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    out, prompts = run(monkeypatch, flat(GOOD), flat(GOOD))
    assert out["ok"] is False and "ran 4 paragraphs together" in out["reason"]
    assert "ran 4 paragraphs together" in prompts[1]
