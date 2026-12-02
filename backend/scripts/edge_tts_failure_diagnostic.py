"""Targeted reproduction of reported Edge-TTS text failures; no statistical benchmark."""

from __future__ import annotations

import asyncio
import json
import socket
import time
from datetime import datetime, timezone
from pathlib import Path

import aiohttp
import edge_tts


VOICE = "ru-RU-SvetlanaNeural"
OUTPUT = Path(__file__).with_name("edge_tts_failure_diagnostic_results.jsonl")
TROUBLESHOOTING_URL = "https://github.com/rany2/edge-tts/blob/master/TROUBLESHOOTING.md"

FAILED_TEXTS = {
    "failed_1_arturia": "Arturia — французская компания, основанная в 1999 году в Гренобле; она создает музыкальное программное обеспечение и оборудование для музыкантов и продюсеров.",
    "failed_2_midi": "MIDI-клавиатурами и программой Pigments для создания звуков.",
    "failed_3_nowkie": "Nowkie — псевдоним белорусского видеоблогера Ильи Сецко, который публикует юмористические видео и музыкальный контент на YouTube и в социальных сетях.",
    "failed_4_year": "в конце 2024-го и начале 2025 года привлек внимание пародийным банком и связанным с ним мемкоином.",
}
PASSED_TEXTS = {
    "passed_1_arturia_context": "Компания известна виртуальными версиями классических синтезаторов в линейке V Collection, а также собственными синтезаторами,",
    "passed_2_nowkie_context": "Он начал вести канал в 2019 году и стал широко известен благодаря коротким роликам и интернет-проектам;",
}

VARIANTS = {
    "a_dash_to_comma": (
        "failed_1_arturia",
        FAILED_TEXTS["failed_1_arturia"].replace("—", ","),
    ),
    "b_semicolon_to_period_failed_1": (
        "failed_1_arturia",
        FAILED_TEXTS["failed_1_arturia"].replace(";", "."),
    ),
    "b_semicolon_to_period_control": (
        "passed_2_nowkie_context",
        PASSED_TEXTS["passed_2_nowkie_context"].replace(";", "."),
    ),
    "c_years_as_words": (
        "failed_4_year",
        FAILED_TEXTS["failed_4_year"].replace(
            "в конце 2024-го и начале 2025 года",
            "в конце две тысячи двадцать четвертого года и начале две тысячи двадцать пятого года",
        ),
    ),
    "d_no_latin_arturia": (
        "failed_1_arturia",
        FAILED_TEXTS["failed_1_arturia"].replace("Arturia", "Артурия"),
    ),
    "d_no_latin_midi": (
        "failed_2_midi",
        FAILED_TEXTS["failed_2_midi"].replace("MIDI", "МИДИ").replace("Pigments", "Пигментс"),
    ),
    "d_no_latin_nowkie": (
        "failed_3_nowkie",
        FAILED_TEXTS["failed_3_nowkie"].replace("Nowkie", "Ноуки").replace("YouTube", "Ютуб"),
    ),
}

REQUEST_GROUPS = {
    "arturia_request": (
        FAILED_TEXTS["failed_1_arturia"],
        PASSED_TEXTS["passed_1_arturia_context"],
        FAILED_TEXTS["failed_2_midi"],
    ),
    "nowkie_request": (
        FAILED_TEXTS["failed_3_nowkie"],
        PASSED_TEXTS["passed_2_nowkie_context"],
        FAILED_TEXTS["failed_4_year"],
    ),
}


async def synthesize(
    text: str,
    label: str,
    connector: aiohttp.TCPConnector,
    *,
    timeout_s: float = 18.0,
) -> dict:
    started = time.perf_counter()
    first_audio_ms = None
    byte_count = 0
    error = None

    async def consume() -> None:
        nonlocal first_audio_ms, byte_count
        communicate = edge_tts.Communicate(
            text,
            VOICE,
            connector=connector,
            connect_timeout=5,
            receive_timeout=15,
            max_retries=0,
        )
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                if first_audio_ms is None:
                    first_audio_ms = round((time.perf_counter() - started) * 1000, 1)
                byte_count += len(chunk["data"])

    try:
        await asyncio.wait_for(consume(), timeout=timeout_s)
        if byte_count == 0:
            raise RuntimeError("Edge-TTS returned no audio bytes")
    except asyncio.CancelledError:
        raise
    except Exception as caught:
        error = f"{type(caught).__name__}: {caught}"

    return {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "label": label,
        "voice": VOICE,
        "text": text,
        "status": "success" if error is None else "error",
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
        "first_audio_ms": first_audio_ms,
        "bytes": byte_count,
        "error": error,
    }


async def main() -> None:
    connector = aiohttp.TCPConnector(family=socket.AF_INET, limit=10, ttl_dns_cache=300)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    try:
        with OUTPUT.open("w", encoding="utf-8") as output:
            print(f"edge_tts={getattr(edge_tts, '__version__', 'unknown')} voice={VOICE}")
            print("label | try/mode | result | elapsed_ms | first_audio_ms | bytes | error")

            async def record(result: dict, run_label: str) -> None:
                result["run_label"] = run_label
                output.write(json.dumps(result, ensure_ascii=False) + "\n")
                output.flush()
                error_short = result["error"] or ""
                print(
                    f"{result['label']} | {run_label} | {result['status']} | "
                    f"{result['elapsed_ms']} | {result['first_audio_ms']} | "
                    f"{result['bytes']} | {error_short}",
                    flush=True,
                )

            # Each original failing text is sent three times in strict sequence.
            for text_id, text in FAILED_TEXTS.items():
                for repeat in range(1, 4):
                    await record(
                        await synthesize(text, text_id, connector),
                        f"original_try_{repeat}",
                    )

            # Each requested text variant is sent once, sequentially.
            for variant, (source_id, text) in VARIANTS.items():
                await record(
                    await synthesize(text, f"{source_id}:{variant}", connector),
                    "variant_once",
                )

            # Reproduce the two reported 3-chunk requests, concurrently and in order.
            for request_id, texts in REQUEST_GROUPS.items():
                parallel_results = await asyncio.gather(*(
                    synthesize(text, f"{request_id}:seq{seq}", connector)
                    for seq, text in enumerate(texts, start=1)
                ))
                for result in parallel_results:
                    await record(result, "parallel_3")

                for seq, text in enumerate(texts, start=1):
                    result = await synthesize(text, f"{request_id}:seq{seq}", connector)
                    await record(result, "sequential_3")
    finally:
        await connector.close()

    print(f"Detailed results: {OUTPUT.resolve()}")


if __name__ == "__main__":
    asyncio.run(main())
