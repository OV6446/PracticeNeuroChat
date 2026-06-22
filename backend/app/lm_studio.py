import json
from collections.abc import AsyncIterator
from typing import TypedDict

import httpx
from fastapi import HTTPException, status

from app.config import settings
from app.models import Message


class ChatMessage(TypedDict):
    role: str
    content: str


def messages_to_payload(messages: list[Message]) -> list[ChatMessage]:
    return [{"role": msg.role, "content": msg.content} for msg in messages]


def _build_payload(messages: list[ChatMessage], stream: bool) -> dict:
    return {
        "model": settings.lm_studio_model,
        "messages": messages,
        "temperature": 0.7,
        "stream": stream,
    }


def _lm_studio_url() -> str:
    return f"{settings.lm_studio_base_url.rstrip('/')}/chat/completions"


def _handle_lm_studio_error(exc: Exception) -> HTTPException:
    if isinstance(exc, httpx.ConnectError):
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="LM Studio недоступен. Запустите сервер в LM Studio (Local Server → Start Server).",
        )
    if isinstance(exc, httpx.TimeoutException):
        return HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="LM Studio не ответил вовремя. Попробуйте снова или уменьшите длину запроса.",
        )
    if isinstance(exc, httpx.HTTPStatusError):
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Ошибка LM Studio: {exc.response.text}",
        )
    return HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Не удалось получить ответ от LM Studio",
    )


async def get_lm_studio_response(messages: list[Message]) -> str:
    return await get_lm_studio_response_from_payload(messages_to_payload(messages))


async def get_lm_studio_response_from_payload(messages: list[ChatMessage]) -> str:
    payload = _build_payload(messages, stream=False)
    url = _lm_studio_url()

    try:
        async with httpx.AsyncClient(timeout=settings.lm_studio_timeout) as client:
            response = await client.post(url, json=payload)
            response.raise_for_status()
            data = response.json()
    except Exception as exc:
        raise _handle_lm_studio_error(exc) from exc

    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Неожиданный формат ответа от LM Studio",
        )


async def stream_lm_studio_response(messages: list[ChatMessage]) -> AsyncIterator[str]:
    payload = _build_payload(messages, stream=True)
    url = _lm_studio_url()

    try:
        async with httpx.AsyncClient(timeout=settings.lm_studio_timeout) as client:
            async with client.stream("POST", url, json=payload) as response:
                response.raise_for_status()
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        chunk = json.loads(data)
                        content = chunk["choices"][0].get("delta", {}).get("content", "")
                    except (KeyError, IndexError, json.JSONDecodeError):
                        continue
                    if content:
                        yield content
    except HTTPException:
        raise
    except Exception as exc:
        raise _handle_lm_studio_error(exc) from exc
