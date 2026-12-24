"""Gemini adapter — the newsletter picker model per decision #2 (gemini-2.5-pro).

Built on ``google-genai``, Google's current SDK. The previous ``google-generativeai`` package is
deprecated (it logged a FutureWarning at every engine start) and was sync-only, so each call ran in a
thread; ``google-genai`` has a native async client.
"""

from __future__ import annotations

from typing import Any

from google import genai
from google.genai import types

from writer_engine.config import get_settings
from writer_engine.rate_limit.retry import with_retry
from writer_engine.telemetry.logging import get_logger
from writer_engine.telemetry.metrics import LLM_CALLS, LLM_TOKENS

from .router import LLMResponse

logger = get_logger("llm.gemini")

THINKING_HEADROOM = 8192
"""Gemini 2.5 models think before they answer, and the thinking tokens count against
``max_output_tokens``. Callers size ``max_tokens`` for the ANSWER, so on DEV 2026-10-27 a pick asking
for 8,192 tokens got a story list cut off mid-string at ~11k characters (``Unterminated string``):
the thinking had used the rest. The answer gets what the caller asked for; thinking gets this on top."""

MAX_OUTPUT_TOKENS = 65536


def output_budget(model: str, max_tokens: int) -> int:
    """``max_output_tokens`` for ``model``: the caller's answer budget, plus thinking room on 2.5."""
    if "2.5" in model:
        return min(MAX_OUTPUT_TOKENS, max_tokens + THINKING_HEADROOM)
    return max_tokens


class GeminiAdapter:
    """Thin async Gemini adapter over ``google.genai.Client.aio``."""

    provider: str = "gemini"

    def __init__(
        self, *, api_key: str | None = None, service: str = "writer-engine", client: Any | None = None
    ) -> None:
        key = api_key or get_settings().gemini_api_key
        if not key and client is None:
            raise RuntimeError("Gemini not configured — set GEMINI_API_KEY")
        # One attempt in the SDK: ``with_retry`` below is the single retry layer, with the same
        # backoff and jitter as the other providers. Two stacked layers would multiply the attempts.
        self._client = client or genai.Client(
            api_key=key, http_options=types.HttpOptions(retry_options=types.HttpRetryOptions(attempts=1))
        )
        self._service = service

    async def complete(
        self,
        *,
        model: str,
        system: str | None,
        prompt: str,
        max_tokens: int = 4096,
        temperature: float = 0.7,
        cache_system: bool = True,
        stream: bool = False,  # accepted for protocol parity; ignored
    ) -> LLMResponse:
        config = types.GenerateContentConfig(
            system_instruction=system or None,
            max_output_tokens=output_budget(model, max_tokens),
            temperature=temperature,
        )

        try:
            # B8: this adapter had NO retry, and it carries every hub turn (voice + chat), so one
            # 429 failed the user's request outright. google.genai.errors.APIError carries ``code``,
            # which is what retry.status_of reads.
            response = await with_retry(
                lambda: self._client.aio.models.generate_content(model=model, contents=prompt, config=config),
                provider=self.provider,
                model=model,
            )
        except Exception:
            LLM_CALLS.labels(service=self._service, provider=self.provider, model=model, status="error").inc()
            raise

        usage = getattr(response, "usage_metadata", None)
        prompt_tok = int(getattr(usage, "prompt_token_count", 0) or 0)
        # Gemini 2.5 bills thinking tokens at the output rate, but candidates_token_count leaves them
        # out — counting only candidates under-reported every hub/picker call. Implicitly cached
        # prompt tokens (included in prompt_token_count) bill at the cache rate.
        thoughts = int(getattr(usage, "thoughts_token_count", 0) or 0)
        cached = min(int(getattr(usage, "cached_content_token_count", 0) or 0), prompt_tok)
        in_tok = prompt_tok - cached
        out_tok = int(getattr(usage, "candidates_token_count", 0) or 0) + thoughts
        text = response.text or ""
        # MAX_TOKENS here means the same thing Anthropic's stop_reason does: the reply was cut off.
        candidates = getattr(response, "candidates", None) or []
        finish = str(getattr(candidates[0], "finish_reason", "") or "") if candidates else ""
        truncated = finish.upper().endswith("MAX_TOKENS")
        if truncated:
            logger.warning(
                "llm.truncated", model=model, max_tokens=max_tokens, chars=len(text), stream=stream
            )

        LLM_CALLS.labels(service=self._service, provider=self.provider, model=model, status="ok").inc()
        if in_tok:
            LLM_TOKENS.labels(service=self._service, provider=self.provider, model=model, kind="input").inc(
                in_tok
            )
        if out_tok:
            LLM_TOKENS.labels(service=self._service, provider=self.provider, model=model, kind="output").inc(
                out_tok
            )

        return LLMResponse(
            text=text,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cache_read_tokens=cached,
            model=model,
            provider=self.provider,
            request_id=str(getattr(response, "response_id", "") or ""),
            truncated=truncated,
        )
