"""Measure Edge-TTS latency and output duration for unique Russian utterances."""

from __future__ import annotations

import argparse
import asyncio
import json
import secrets
import statistics
import sys
import time
from contextvars import ContextVar
from datetime import datetime, timezone
from pathlib import Path

import aiohttp
import edge_tts


VOICE = "ru-RU-SvetlanaNeural"
BITRATE_BPS = 48_000  # edge-tts default: audio-24khz-48kbitrate-mono-mp3
TARGET_LENGTHS = (20, 40, 60, 90, 130)
TEXT_TEMPLATES = {
    20: "Речь {code} звучит тихо.",
    40: "Речь {code} звучит тихо. Голос звучит мягко.",
    60: "Речь {code} звучит тихо. Голос звучит мягко. Голос звучит ровно.",
    90: "Речь {code} звучит тихо. Голос звучит мягко. Голос звучит ровно. Чтец читает текст очень ясно.",
    130: "Речь {code} звучит тихо. Голос звучит мягко. Голос звучит ровно. Чтец читает текст очень ясно. Проверка речи проходила очень спокойно.",
}
RESULTS_PATH = Path(__file__).with_name("edge_tts_length_benchmark_results.jsonl")
_REQUEST_TRACE: ContextVar[dict | None] = ContextVar("edge_tts_length_benchmark_trace", default=None)
_ORIGINAL_WS_CONNECT = aiohttp.ClientSession._ws_connect


async def _timed_ws_connect(session, url, *args, **kwargs):
    trace = _REQUEST_TRACE.get()
    if not trace or "speech.platform.bing.com" not in str(url):
        return await _ORIGINAL_WS_CONNECT(session, url, *args, **kwargs)
    started_at = time.perf_counter()
    try:
        result = await _ORIGINAL_WS_CONNECT(session, url, *args, **kwargs)
    except Exception as error:
        trace["handshakes"].append({
            "started_at": started_at,
            "completed_at": None,
            "elapsed_ms": (time.perf_counter() - started_at) * 1000,
            "error": f"{type(error).__name__}: {error}",
        })
        raise
    completed_at = time.perf_counter()
    trace["handshakes"].append({
        "started_at": started_at,
        "completed_at": completed_at,
        "elapsed_ms": (completed_at - started_at) * 1000,
        "error": None,
    })
    return result


_timed_ws_connect._edge_length_benchmark = True
aiohttp.ClientSession._ws_connect = _timed_ws_connect


def make_unique_text(target_length: int, used_codes: set[int]) -> tuple[int, str]:
    code = 10 + secrets.randbelow(90)
    while code in used_codes:
        code = 10 + secrets.randbelow(90)
    used_codes.add(code)
    text = TEXT_TEMPLATES[target_length].format(code=f"{code:02d}")
    if len(text) != target_length:
        raise RuntimeError(f"Expected {target_length} chars, got {len(text)}: {text!r}")
    return code, text


async def synthesize(target_length: int, seq: int, code: int, text: str, timeout_s: float) -> dict:
    request_started = time.perf_counter()
    first_audio_at = None
    first_audio_after_handshake_ms = None
    first_handshake_ms = None
    successful_handshake_completed_at = None
    total_bytes = 0
    errors = []
    attempts = 0

    for attempt in range(1, 3):
        attempts = attempt
        trace = {"handshakes": []}
        trace_token = _REQUEST_TRACE.set(trace)
        attempt_first_audio_at = None
        attempt_bytes = 0
        try:
            async def receive_audio() -> None:
                nonlocal attempt_first_audio_at, attempt_bytes
                communicate = edge_tts.Communicate(
                    text, VOICE, connect_timeout=5, receive_timeout=20, max_retries=0,
                )
                async for chunk in communicate.stream():
                    if chunk["type"] == "audio":
                        if attempt_first_audio_at is None:
                            attempt_first_audio_at = time.perf_counter()
                        attempt_bytes += len(chunk["data"])

            await asyncio.wait_for(receive_audio(), timeout=timeout_s)
            if not attempt_bytes:
                raise RuntimeError("Edge-TTS returned no audio bytes")
            total_bytes = attempt_bytes
            first_audio_at = attempt_first_audio_at
            successful_handshake = next(
                (item for item in reversed(trace["handshakes"]) if item["completed_at"] is not None),
                None,
            )
            if successful_handshake:
                first_handshake_ms = successful_handshake["elapsed_ms"]
                successful_handshake_completed_at = successful_handshake["completed_at"]
                first_audio_after_handshake_ms = (
                    (first_audio_at - successful_handshake_completed_at) * 1000
                    if first_audio_at is not None else None
                )
            break
        except asyncio.CancelledError:
            raise
        except Exception as error:
            errors.append(f"{type(error).__name__}: {error}")
        finally:
            _REQUEST_TRACE.reset(trace_token)

    ready_at = time.perf_counter()
    sound_duration_s = total_bytes * 8 / BITRATE_BPS if total_bytes else None
    return {
        "seq": seq,
        "target_chars": target_length,
        "actual_chars": len(text),
        "code": code,
        "text": text,
        "handshake_ms": round(first_handshake_ms, 1) if first_handshake_ms is not None else None,
        "first_audio_after_handshake_ms": round(first_audio_after_handshake_ms, 1)
        if first_audio_after_handshake_ms is not None else None,
        "first_audio_from_start_ms": round((first_audio_at - request_started) * 1000, 1)
        if first_audio_at is not None else None,
        "ready_from_start_ms": round((ready_at - request_started) * 1000, 1),
        "ready_after_handshake_ms": round((ready_at - successful_handshake_completed_at) * 1000, 1)
        if successful_handshake_completed_at is not None else None,
        "bytes": total_bytes,
        "bitrate_bps": BITRATE_BPS,
        "estimated_audio_duration_s": round(sound_duration_s, 3) if sound_duration_s is not None else None,
        "errors": errors,
        "retries": max(0, attempts - 1),
    }


async def run_length(target_length: int, round_index: int, used_codes: set[int], timeout_s: float) -> dict:
    started_at = time.perf_counter()
    samples = [make_unique_text(target_length, used_codes) for _ in range(3)]
    results = await asyncio.gather(*(
        synthesize(target_length, seq, code, text, timeout_s)
        for seq, (code, text) in enumerate(samples, start=1)
    ))
    return {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "round": round_index,
        "target_chars": target_length,
        "worker_count": 3,
        "ready_all_workers_ms": round((time.perf_counter() - started_at) * 1000, 1),
        "errors": sum(bool(result["errors"]) for result in results),
        "retries": sum(result["retries"] for result in results),
        "chunks": results,
    }


def spread(values: list[float], unit: str = "ms") -> str:
    if not values:
        return "n/a"
    average = statistics.fmean(values)
    deviation = statistics.pstdev(values) if len(values) > 1 else 0
    return f"{average:.1f} +/- {deviation:.1f} {unit} ({min(values):.1f}-{max(values):.1f})"


def print_summary(records: list[dict]) -> None:
    print("\nSUMMARY: mean +/- population SD; min-max")
    print("length | n | handshake | first audio after handshake | ready from start | ready after handshake | bytes | estimated sound | errors/retries")
    for target_length in TARGET_LENGTHS:
        chunks = [
            chunk for record in records if record["target_chars"] == target_length
            for chunk in record["chunks"]
        ]
        handshake = [chunk["handshake_ms"] for chunk in chunks if chunk["handshake_ms"] is not None]
        after_handshake = [
            chunk["first_audio_after_handshake_ms"] for chunk in chunks
            if chunk["first_audio_after_handshake_ms"] is not None
        ]
        ready_after_handshake = [
            chunk["ready_after_handshake_ms"] for chunk in chunks
            if chunk["ready_after_handshake_ms"] is not None
        ]
        ready_from_start = [
            chunk["ready_from_start_ms"] for chunk in chunks
            if chunk["ready_from_start_ms"] is not None and chunk["bytes"]
        ]
        byte_counts = [chunk["bytes"] for chunk in chunks if chunk["bytes"]]
        sound_durations = [
            chunk["estimated_audio_duration_s"] for chunk in chunks
            if chunk["estimated_audio_duration_s"] is not None
        ]
        errors = sum(bool(chunk["errors"]) for chunk in chunks)
        retries = sum(chunk["retries"] for chunk in chunks)
        print(
            f"{target_length} | {len(after_handshake)}/15 | {spread(handshake)} | {spread(after_handshake)} "
            f"| {spread(ready_from_start)} | {spread(ready_after_handshake)} "
            f"| {spread(byte_counts, 'bytes')} "
            f"| {spread(sound_durations, 's')} | {errors}/{retries}"
        )


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=5, help="complete cycles (minimum 5)")
    parser.add_argument("--timeout", type=float, default=30, help="timeout for each speech request")
    parser.add_argument("--output", type=Path, default=RESULTS_PATH)
    parser.add_argument("--summary-only", action="store_true", help="summarize a saved JSONL without network calls")
    args = parser.parse_args()
    if args.rounds < 5:
        parser.error("--rounds must be at least 5")
    for length, template in TEXT_TEMPLATES.items():
        actual_length = len(template.format(code="12"))
        if actual_length != length:
            parser.error(f"template for {length} chars produces {actual_length}")

    used_codes: set[int] = set()
    results: list[dict] = []
    if args.summary_only:
        with args.output.open(encoding="utf-8") as saved:
            results = [json.loads(line) for line in saved]
        print_summary(results)
        print(f"Detailed runs: {args.output.resolve()}")
        return
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8") as output:
        print(f"python={sys.version.split()[0]} edge_tts={getattr(edge_tts, '__version__', 'unknown')}")
        print(f"voice={VOICE} bitrate_bps={BITRATE_BPS} workers=3 rounds={args.rounds}")
        for round_index in range(args.rounds):
            offset = round_index % len(TARGET_LENGTHS)
            lengths = TARGET_LENGTHS[offset:] + TARGET_LENGTHS[:offset]
            for target_length in lengths:
                record = await run_length(target_length, round_index + 1, used_codes, args.timeout)
                results.append(record)
                line = json.dumps(record, ensure_ascii=False)
                output.write(line + "\n")
                output.flush()
                print(line, flush=True)
    print_summary(results)
    print(f"Detailed runs: {args.output.resolve()}")


if __name__ == "__main__":
    asyncio.run(main())
