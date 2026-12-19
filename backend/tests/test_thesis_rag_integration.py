"""Tests for AVARA thesis/rag-integration branch: thesis RAG client, TTS badge compatibility, and /api/settings security."""

import asyncio
import sys
from pathlib import Path
from unittest.mock import AsyncMock, patch

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from thesis_rag_client import format_thesis_response_for_avara


def test_format_thesis_response_voice_mode_and_badges():
    payload = {
        "answer": "Предварительная защита проводится за 4 недели до защиты [C1].",
        "spoken_text": "Предварительная защита проводится за 4 недели до защиты.",
        "refused": False,
        "sources": [
            {"doc_id": "aitu_master_thesis_grading_ru", "page": 3},
            {"doc_id": "aitu_master_thesis_grading_ru", "page": 4},
        ],
    }
    formatted = format_thesis_response_for_avara(payload, voice_mode=True)
    assert "【doc:aitu_master_thesis_grading_ru】" in formatted
    assert "[C1]" not in formatted
    assert formatted.startswith("Предварительная защита проводится за 4 недели")


def test_format_thesis_response_refusal_has_no_badges():
    payload = {
        "answer": "В доступных документах нет ответа.",
        "spoken_text": "В доступных документах нет ответа.",
        "refused": True,
        "sources": [{"doc_id": "aitu_academic_policy_ru"}],
    }
    formatted = format_thesis_response_for_avara(payload, voice_mode=True)
    assert "【doc:" not in formatted


def test_app_logic_thesis_rag_provider_streams_response():
    from app_logic import AppLogic

    logic = AppLogic()
    fake_payload = {
        "answer": "Предзащита проходит за 4 недели [C1].",
        "spoken_text": "Предзащита проходит за 4 недели.",
        "refused": False,
        "sources": [{"doc_id": "aitu_master_thesis_grading_ru"}],
    }

    async def _run():
        with patch("thesis_rag_client.ask_thesis_rag", new=AsyncMock(return_value=fake_payload)):
            chunks = []
            async for tok in logic.ask_query(
                user_text="За сколько недель проходит предзащита?",
                rag_provider="thesis",
                thesis_rag_mode="hybrid",
                thesis_user_role="public",
                thesis_voice_mode=True,
            ):
                chunks.append(tok)
            return "".join(chunks).strip()

    out = asyncio.run(_run())
    assert "Предзащита проходит за 4 недели." in out
    assert "【doc:aitu_master_thesis_grading_ru】" in out


def test_thesis_defense_mode_tts_timeout():
    from server import (
        THESIS_DEFENSE_TTS_NOTICE,
        THESIS_DEFENSE_TTS_TIMEOUT_S,
        get_edge_first_audio_timeout_s,
        is_thesis_defense_mode,
    )

    assert THESIS_DEFENSE_TTS_TIMEOUT_S == 5.0
    assert THESIS_DEFENSE_TTS_NOTICE == "озвучка недоступна"
    assert is_thesis_defense_mode("thesis", {}) is True
    assert get_edge_first_audio_timeout_s("thesis", {}) == 5.0
    assert get_edge_first_audio_timeout_s("thesis", {"thesisDefenseMode": False}) == 10.0
    assert get_edge_first_audio_timeout_s("local", {}) == 10.0
