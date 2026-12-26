import json
import os
import re
from typing import Literal

import httpx

Provider = Literal["ollama", "gemini"]


class ProviderError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def configured():
    return {
        "ollama": bool(os.getenv("OLLAMA_MODEL", "").strip()),
        "gemini": bool(
            os.getenv("GEMINI_API_KEY", "").strip()
            and re.fullmatch(r"[\w.-]+", os.getenv("GEMINI_MODEL", ""))
        ),
    }


def generate(
    provider: Provider,
    instructions: str,
    context: str,
    schema: dict,
    *,
    evaluation: bool = False,
) -> str:
    if not configured()[provider]:
        raise ProviderError(503, f"{provider} is not configured.")
    headers = {}
    if provider == "gemini":
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            + os.environ["GEMINI_MODEL"]
            + ":generateContent"
        )
        headers["x-goog-api-key"] = os.environ["GEMINI_API_KEY"]
        body = {
            "systemInstruction": {"parts": [{"text": instructions}]},
            "contents": [{"role": "user", "parts": [{"text": context}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseJsonSchema": schema,
            },
        }
    else:
        url = "http://127.0.0.1:11434/api/chat"
        body = {
            "model": os.environ["OLLAMA_MODEL"],
            "stream": False,
            "format": schema,
            "messages": [
                {"role": "system", "content": instructions},
                {"role": "user", "content": context},
            ],
        }
        if evaluation:
            body.update(
                think=False,
                options={"temperature": 0, "num_predict": 720, "num_ctx": 4096},
            )
    try:
        timeout = float(os.getenv("AI_TIMEOUT_SECONDS", "60"))
        if not 0 < timeout <= 180:
            raise ValueError
    except ValueError:
        raise ProviderError(503, "Invalid AI timeout configuration.") from None
    try:
        with httpx.stream(
            "POST", url, json=body, headers=headers, timeout=timeout, trust_env=False
        ) as response:
            response.raise_for_status()
            raw = bytearray()
            for chunk in response.iter_bytes():
                if len(raw) + len(chunk) > 131072:
                    raise ValueError
                raw.extend(chunk)
        result = json.loads(raw)
        from .operations import tokens

        counts = tokens.get()
        if counts is not None:
            usage = result.get("usageMetadata") or {}
            for name, value in (
                (
                    "input_tokens",
                    usage.get("promptTokenCount", result.get("prompt_eval_count")),
                ),
                (
                    "output_tokens",
                    usage.get("candidatesTokenCount", result.get("eval_count")),
                ),
            ):
                if isinstance(value, int) and value >= 0:
                    counts[name] = value
        if provider == "gemini":
            candidate = result["candidates"][0]
            if candidate["finishReason"] != "STOP":
                raise ValueError
            return candidate["content"]["parts"][0]["text"]
        if result["done"] is not True or result.get("done_reason", "stop") != "stop":
            raise ValueError
        return result["message"]["content"]
    except httpx.TimeoutException:
        raise ProviderError(504, f"{provider} timed out.") from None
    except httpx.HTTPStatusError as exc:
        raise ProviderError(
            502,
            f"{provider} returned HTTP {exc.response.status_code}. Check model and access.",
        ) from None
    except httpx.HTTPError:
        raise ProviderError(503, f"{provider} unavailable.") from None
    except (KeyError, IndexError, ValueError, TypeError, RecursionError):
        raise ProviderError(502, f"{provider} returned incomplete data.") from None
