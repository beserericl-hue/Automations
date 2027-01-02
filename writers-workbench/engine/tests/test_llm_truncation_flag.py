"""A reply cut off at max_tokens must say so on the response, not only in a log line.

The provider adapters already knew: Anthropic's ``stop_reason == "max_tokens"`` was logged as
``llm.truncated`` and then dropped. Because the signal never reached ``LLMResponse``,
``complete_structured`` could not tell a cut-off reply from a malformed one, so it sent the
half-written JSON to a repair call with the same budget, which truncated in turn. The author of a
chapter saw the result as "Expecting value: line 160 column 16 (char 15968)" (DEV 2026-12-24).
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from writer_engine.config import get_settings


@pytest.fixture(autouse=True)
def _fresh_settings() -> Any:
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


class _Usage:
    input_tokens = 10
    output_tokens = 4096
    cache_read_input_tokens = 0
    cache_creation_input_tokens = 0
    cache_creation = None


class _Block:
    type = "text"

    def __init__(self, text: str) -> None:
        self.text = text


class _Msg:
    def __init__(self, text: str, stop_reason: str) -> None:
        self.content = [_Block(text)]
        self.stop_reason = stop_reason
        self.usage = _Usage()
        self.id = "msg_1"


def _adapter(monkeypatch: pytest.MonkeyPatch, msg: _Msg) -> Any:
    from writer_engine.llm.anthropic_client import AnthropicAdapter

    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test-key")
    monkeypatch.setenv("ANTHROPIC_WORKSPACE_ID", "")
    get_settings.cache_clear()
    adapter = AnthropicAdapter(service="test")

    async def create(**_kw: Any) -> _Msg:
        return msg

    monkeypatch.setattr(adapter._client.messages, "create", create)
    return adapter


def _complete(adapter: Any) -> Any:
    return asyncio.run(adapter.complete(model="claude-sonnet-4-6", system="s", prompt="p"))


def test_anthropic_marks_a_reply_that_hit_max_tokens(monkeypatch: pytest.MonkeyPatch) -> None:
    out = _complete(_adapter(monkeypatch, _Msg('{"a": "half writ', "max_tokens")))
    assert out.truncated is True


def test_anthropic_does_not_mark_a_reply_that_finished(monkeypatch: pytest.MonkeyPatch) -> None:
    out = _complete(_adapter(monkeypatch, _Msg('{"a": "whole"}', "end_turn")))
    assert out.truncated is False


def test_a_response_is_not_truncated_by_default() -> None:
    """Every other adapter and every test double gets the safe value."""
    from writer_engine.llm.router import LLMResponse

    assert LLMResponse(text="x").truncated is False


@pytest.mark.parametrize(("max_tokens", "streamed"), [(12_288, False), (24_576, True)])
def test_a_large_budget_streams_without_being_asked(
    monkeypatch: pytest.MonkeyPatch, max_tokens: int, streamed: bool
) -> None:
    """The SDK refuses a non-streaming call this large, so the doubled retry after a truncated reply
    failed before it was sent. A long chapter's Q/A then ended with no report."""
    adapter = _adapter(monkeypatch, _Msg("{}", "end_turn"))
    used: list[str] = []

    class _Stream:
        async def __aenter__(self) -> _Stream:
            used.append("stream")
            return self

        async def __aexit__(self, *_a: Any) -> None:
            return None

        async def get_final_message(self) -> _Msg:
            return _Msg("{}", "end_turn")

    monkeypatch.setattr(adapter._client.messages, "stream", lambda **_kw: _Stream())
    asyncio.run(adapter.complete(model="m", system=None, prompt="p", max_tokens=max_tokens))
    assert bool(used) is streamed
