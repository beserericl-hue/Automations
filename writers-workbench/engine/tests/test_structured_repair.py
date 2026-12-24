"""complete_structured: one repair call when the reply is not the JSON it was asked for.

Found by the newsletter full-send regression: the subject step's live brief (from n8n) ends with a
"Final Deliverable Structure" of a statement, a reasoning breakdown and "Subject Line: ...", and the
model followed it, replying with a markdown essay. json.loads failed at character 0 and the whole
saga stopped after the stories gate. "Reply with strict JSON only" is a request, not a guarantee.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from subject_step import main as subject_main

from writer_engine.llm.router import LLMResponse
from writer_engine.llm.structured import complete_structured
from writer_engine.schemas.newsletter import SubjectLineProposal

ESSAY = (
    "# DEEP CONSIDERATION STATEMENT\n\nThis analysis represents strategic deliberation...\n\n"
    "Subject Line: The data that survived the collapse\nPre-header Text: And who is reading it now"
)
GOOD = (
    '{"subject_line": "The data that survived the collapse", "pre_header_text": "And who is reading it now",'
    ' "additional_subject_lines": ["a", "b", "c"], "subject_line_reasoning": "r", "pre_header_text_reasoning": "p"}'
)


class FakeRouter:
    def __init__(self, *replies: str) -> None:
        self.replies = list(replies)
        self.calls: list[dict[str, Any]] = []

    async def complete(self, **kw: Any) -> LLMResponse:
        self.calls.append(kw)
        return LLMResponse(text=self.replies.pop(0))


def run(router: FakeRouter) -> SubjectLineProposal:
    proposal, _ = asyncio.run(
        complete_structured(
            router,  # type: ignore[arg-type]
            provider="anthropic",
            model="m",
            system="s",
            prompt="p",
            schema=SubjectLineProposal,
        )
    )
    return proposal


def test_a_reply_that_parses_costs_one_call() -> None:
    router = FakeRouter(GOOD)
    assert run(router).subject_line == "The data that survived the collapse"
    assert len(router.calls) == 1


def test_an_essay_is_repaired_from_its_own_text() -> None:
    router = FakeRouter(ESSAY, GOOD)
    assert run(router).pre_header_text == "And who is reading it now"
    assert len(router.calls) == 2
    repair = router.calls[1]
    # The model is handed its own reply and the fields it must produce.
    assert "DEEP CONSIDERATION STATEMENT" in repair["prompt"]
    assert "subject_line" in repair["prompt"] and "pre_header_text" in repair["prompt"]
    assert repair["temperature"] == 0.0


def test_a_reply_that_fails_the_schema_is_repaired_too() -> None:
    router = FakeRouter('{"subject_line": "only half"}', GOOD)
    assert run(router).subject_line == "The data that survived the collapse"
    assert "failed schema" in router.calls[1]["prompt"]


def test_two_bad_replies_still_raise() -> None:
    with pytest.raises(ValueError, match="did not return valid JSON"):
        run(FakeRouter(ESSAY, ESSAY))


def test_the_subject_prompt_says_where_the_deliverable_goes() -> None:
    assert "replaces the Final Deliverable Structure" in subject_main._OUTPUT_FORMAT
    for field in SubjectLineProposal.model_fields:
        assert f'"{field}"' in subject_main._OUTPUT_FORMAT


# ---------------------------------------------------------------------------
# A truncated reply is asked again with room, not "repaired" (DEV 2026-12-24).
#
# The chapter's "Update outline & story bible to match this chapter" ran at max_tokens=4096. The
# proposal restates every corrected description in full, so it ran past the cap and stopped
# mid-JSON. The repair call then inherited the SAME cap and was handed the 16 KB cut-off reply, so
# it truncated too, and the author saw the parser's offset: "Expecting value: line 160 column 16
# (char 15968)".
# ---------------------------------------------------------------------------

TRUNCATED = '{"subject_line": "The data that survived the colla'


class TruncatingRouter:
    """Replies are (text, truncated) pairs, in order."""

    def __init__(self, *replies: tuple[str, bool]) -> None:
        self.replies = list(replies)
        self.calls: list[dict[str, Any]] = []

    async def complete(self, **kw: Any) -> LLMResponse:
        self.calls.append(kw)
        text, truncated = self.replies.pop(0)
        return LLMResponse(text=text, truncated=truncated)


def _run(router: Any, **kw: Any) -> SubjectLineProposal:
    proposal, _ = asyncio.run(
        complete_structured(
            router,
            provider="anthropic",
            model="m",
            system="s",
            prompt="p",
            schema=SubjectLineProposal,
            **kw,
        )
    )
    return proposal


def test_a_truncated_reply_is_asked_again_with_more_room() -> None:
    router = TruncatingRouter((TRUNCATED, True), (GOOD, False))
    assert _run(router, max_tokens=4096).subject_line == "The data that survived the collapse"
    # Two calls: the original and the SAME question again, not a repair of the cut-off text.
    assert len(router.calls) == 2
    assert router.calls[0]["max_tokens"] == 4096
    assert router.calls[1]["max_tokens"] == 8192
    assert router.calls[1]["prompt"] == "p"  # the question, not the broken reply
    assert "<reply>" not in router.calls[1]["prompt"]


def test_a_small_budget_is_raised_to_the_floor_not_merely_doubled() -> None:
    router = TruncatingRouter((TRUNCATED, True), (GOOD, False))
    _run(router, max_tokens=1024)
    assert router.calls[1]["max_tokens"] == 8192  # doubling 1024 would just truncate again


def test_a_reply_that_truncates_twice_says_so_in_plain_words() -> None:
    router = TruncatingRouter((TRUNCATED, True), (TRUNCATED, True))
    with pytest.raises(ValueError) as exc:
        _run(router, max_tokens=4096)
    # Not a character offset: something the author can act on.
    assert "too long to finish" in str(exc.value)
    assert "Expecting value" not in str(exc.value)


def test_the_retry_is_capped_so_it_does_not_grow_without_end() -> None:
    router = TruncatingRouter((TRUNCATED, True), (GOOD, False))
    _run(router, max_tokens=24000)
    assert router.calls[1]["max_tokens"] == 32000  # the ceiling, not 48000


def test_a_malformed_but_complete_reply_is_still_repaired() -> None:
    """The repair path is for a reply that is whole and not JSON. That must keep working."""
    router = TruncatingRouter((ESSAY, False), (GOOD, False))
    assert _run(router, max_tokens=4096).subject_line == "The data that survived the collapse"
    assert len(router.calls) == 2
    assert "<reply>" in router.calls[1]["prompt"]  # this one IS a repair
    assert router.calls[1]["max_tokens"] == 8192  # with room to restate the whole reply


def test_a_repair_that_truncates_says_so_in_plain_words() -> None:
    router = TruncatingRouter((ESSAY, False), (TRUNCATED, True))
    with pytest.raises(ValueError, match="too long to finish"):
        _run(router, max_tokens=4096)


def test_a_router_whose_reply_has_no_truncated_field_still_works() -> None:
    """LLMRouter is a duck-typed seam: the hub and the step services pass their own objects.

    Reading response.truncated straight off the attribute raised AttributeError inside the hub,
    which caught it and downgraded every studio command to plain conversation (DEV 2026-12-24).
    """

    class Bare:
        def __init__(self, text: str) -> None:
            self.text = text

    class BareRouter:
        def __init__(self, *replies: str) -> None:
            self.replies = list(replies)

        async def complete(self, **_kw: Any) -> Any:
            return Bare(self.replies.pop(0))

    assert _run(BareRouter(GOOD)).subject_line == "The data that survived the collapse"
