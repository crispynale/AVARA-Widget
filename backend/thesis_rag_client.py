"""HTTP client bridging AVARA (Avara_Widget) backend to the rag_lab Thesis RAG service (localhost:8090)."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

import aiohttp

DEFAULT_THESIS_RAG_URL = os.getenv("THESIS_RAG_URL", "http://127.0.0.1:8090").rstrip("/")


def format_thesis_response_for_avara(payload: Dict[str, Any], voice_mode: bool = True) -> str:
    """Format rag_lab /ask JSON for AVARA's chat bubble + Edge-TTS pipeline.

    - Uses clean `spoken_text` (no markdown, no [C1], <=180ch sentences) when voice_mode=True.
    - Appends `【doc:<doc_id>】` badges which AVARA's frontend renders as source pills and
      `strip_markdown_links_for_tts()` automatically strips before Edge-TTS speech synthesis.
    """
    text = (payload.get("spoken_text") if voice_mode else payload.get("answer")) or payload.get("answer") or ""
    text = text.strip()
    if payload.get("refused"):
        return text or "В доступных документах нет ответа на этот вопрос."

    seen: List[str] = []
    for src in (payload.get("sources") or []):
        did = src.get("doc_id")
        if did and did not in seen:
            seen.append(did)
    if seen:
        badges = " ".join(f"【doc:{did}】" for did in seen[:3])
        return f"{text} {badges}"
    return text


async def check_thesis_rag_health(base_url: Optional[str] = None) -> Dict[str, Any]:
    url = (base_url or DEFAULT_THESIS_RAG_URL).rstrip("/") + "/health"
    timeout = aiohttp.ClientTimeout(total=5)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.get(url) as resp:
            resp.raise_for_status()
            return await resp.json()


async def ask_thesis_rag(
    query: str,
    user_role: str = "public",
    mode: str = "hybrid",
    voice_mode: bool = True,
    top_k: int = 5,
    base_url: Optional[str] = None,
    ollama_model: Optional[str] = None,
) -> Dict[str, Any]:
    url = (base_url or DEFAULT_THESIS_RAG_URL).rstrip("/") + "/ask"
    body = {
        "query": query,
        "user_role": user_role if user_role in ("public", "staff", "hr", "management") else "public",
        "mode": mode if mode in ("hybrid", "local", "cloud") else "hybrid",
        "top_k": int(top_k),
        "sanitize": True,
        "voice_mode": bool(voice_mode),
    }
    if ollama_model:
        body["ollama_model"] = str(ollama_model).strip()
    timeout = aiohttp.ClientTimeout(total=60)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.post(url, json=body) as resp:
            resp.raise_for_status()
            return await resp.json()
