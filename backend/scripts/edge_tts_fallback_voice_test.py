"""One sequential voice fallback probe for the four reported failing fragments."""

from __future__ import annotations

import asyncio
import json
import socket
import time
from datetime import datetime, timezone
from pathlib import Path

import aiohttp
import edge_tts


VOICE = "ru-RU-DmitryNeural"
TEXTS = {
    "Arturia": "Arturia — французская компания, основанная в 1999 году в Гренобле; она создает музыкальное программное обеспечение и оборудование для музыкантов и продюсеров.",
    "MIDI/Pigments": "MIDI-клавиатурами и программой Pigments для создания звуков.",
    "Nowkie/YouTube": "Nowkie — псевдоним белорусского видеоблогера Ильи Сецко, который публикует юмористические видео и музыкальный контент на YouTube и в социальных сетях.",
    "2024-го": "в конце 2024-го и начале 2025 года привлек внимание пародийным банком и связанным с ним мемкоином.",
}
OUTPUT = Path(__file__).with_name("edge_tts_fallback_voice_results.jsonl")


async def synthesize(text: str, label: str, repeat: int, connector: aiohttp.TCPConnector) -> dict:
    started = time.perf_counter()
    total_bytes = 0
    first_audio_ms = None
    error = None

    async def stream() -> None:
        nonlocal total_bytes, first_audio_ms
        async for chunk in edge_tts.Communicate(
            text, VOICE, connector=connector, connect_timeout=5,
            receive_timeout=15, max_retries=0,
        ).stream():
            if chunk["type"] == "audio":
                if first_audio_ms is None:
                    first_audio_ms = round((time.perf_counter() - started) * 1000, 1)
                total_bytes += len(chunk["data"])

    try:
        await asyncio.wait_for(stream(), timeout=18)
        if not total_bytes:
            raise RuntimeError("Edge-TTS returned no audio bytes")
    except asyncio.CancelledError:
        raise
    except Exception as caught:
        error = f"{type(caught).__name__}: {caught}"

    return {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "voice": VOICE,
        "text_id": label,
        "repeat": repeat,
        "status": "success" if error is None else "error",
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
        "first_audio_ms": first_audio_ms,
        "bytes": total_bytes,
        "error": error,
    }


async def main() -> None:
    connector = aiohttp.TCPConnector(family=socket.AF_INET, limit=2, ttl_dns_cache=300)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    try:
        with OUTPUT.open("w", encoding="utf-8") as output:
            print(f"edge_tts={getattr(edge_tts, '__version__', 'unknown')} voice={VOICE}")
            print("text | repeat | result | elapsed_ms | first_audio_ms | error")
            for label, text in TEXTS.items():
                for repeat in range(1, 4):
                    result = await synthesize(text, label, repeat, connector)
                    output.write(json.dumps(result, ensure_ascii=False) + "\n")
                    output.flush()
                    print(
                        f"{label} | {repeat} | {result['status']} | {result['elapsed_ms']} | "
                        f"{result['first_audio_ms']} | {result['error'] or ''}",
                        flush=True,
                    )
    finally:
        await connector.close()
    print(f"Detailed results: {OUTPUT.resolve()}")


if __name__ == "__main__":
    asyncio.run(main())
