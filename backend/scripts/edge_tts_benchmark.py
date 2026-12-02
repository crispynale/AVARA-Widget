"""Isolated Edge-TTS worker-count benchmark; does not import AVARA modules."""

from __future__ import annotations

import argparse
import asyncio
import json
import secrets
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import edge_tts


VOICE = "ru-RU-SvetlanaNeural"
BASELINE_PATH = Path(__file__).with_name("edge_tts_benchmark_results.jsonl")
UNIQUE_RUNS_PATH = Path(__file__).with_name("edge_tts_benchmark_unique_results.jsonl")
SENTENCES = (
    "Сегодня утром команда проверила новое расписание поездов и заранее сообщила пассажирам об изменениях на центральном вокзале.",
    "После короткого совещания специалисты сравнили результаты эксперимента, записали важные наблюдения и подготовили подробный отчёт.",
    "В небольшом кафе рядом с парком посетители заказали горячий чай, свежую выпечку и несколько сезонных десертов.",
    "Завтра участники проекта продолжат испытания, обсудят замечания пользователей и выберут подходящее время для следующего запуска.",
)
MARKER_SUFFIX = " Код {marker}."
CONFIGS = (
    {"name": "workers=1", "workers": 1, "stagger_ms": 0},
    {"name": "workers=2", "workers": 2, "stagger_ms": 0},
    {"name": "workers=3", "workers": 3, "stagger_ms": 0},
    {"name": "workers=2,stagger=400ms", "workers": 2, "stagger_ms": 400},
)


async def synthesize(text: str, seq: int, queued_at: float, timeout: float) -> dict:
    started_at = time.perf_counter()
    first_audio_ms = None
    first_audio_from_queue_ms = None
    total_bytes = 0

    async def stream_once() -> None:
        nonlocal first_audio_ms, first_audio_from_queue_ms, total_bytes
        async for chunk in edge_tts.Communicate(
            text, VOICE, connect_timeout=5, receive_timeout=20, max_retries=0,
        ).stream():
            if chunk["type"] == "audio":
                if first_audio_ms is None:
                    first_audio_at = time.perf_counter()
                    first_audio_ms = (first_audio_at - started_at) * 1000
                    first_audio_from_queue_ms = (first_audio_at - queued_at) * 1000
                total_bytes += len(chunk["data"])

    errors = []
    retries = 0
    for attempt in range(2):
        try:
            await asyncio.wait_for(stream_once(), timeout=timeout)
            if not total_bytes:
                raise RuntimeError("Edge-TTS returned no audio bytes")
            break
        except asyncio.CancelledError:
            raise
        except Exception as error:
            errors.append(f"{type(error).__name__}: {error}")
            if attempt == 0:
                retries += 1
                first_audio_ms = None
                first_audio_from_queue_ms = None
                total_bytes = 0
            else:
                break

    finished_at = time.perf_counter()
    return {
        "seq": seq,
        "chars": len(text),
        "queue_wait_ms": round((started_at - queued_at) * 1000, 1),
        "first_audio_ms": round(first_audio_ms, 1) if first_audio_ms is not None else None,
        "first_audio_from_queue_ms": round(first_audio_from_queue_ms, 1) if first_audio_from_queue_ms is not None else None,
        "total_ms": round((time.perf_counter() - started_at) * 1000, 1),
        "total_from_queue_ms": round((finished_at - queued_at) * 1000, 1),
        "bytes": total_bytes,
        "errors": errors,
        "retries": retries,
    }


async def run_config(config: dict, sentences: tuple[str, ...], marker: int, timeout: float) -> dict:
    started_at = time.perf_counter()
    jobs: asyncio.Queue = asyncio.Queue()
    for seq, sentence in enumerate(sentences, start=1):
        jobs.put_nowait((seq, sentence))
    chunk_results = [None] * len(sentences)

    async def worker(worker_id: int) -> None:
        delay_s = worker_id * config["stagger_ms"] / 1000
        if delay_s:
            await asyncio.sleep(delay_s)
        while True:
            try:
                seq, sentence = jobs.get_nowait()
            except asyncio.QueueEmpty:
                return
            try:
                chunk_results[seq - 1] = await synthesize(sentence, seq, started_at, timeout)
            finally:
                jobs.task_done()

    await asyncio.gather(*(worker(i) for i in range(config["workers"])))
    return {
        "marker": marker,
        "texts": list(sentences),
        "ready_ms": round((time.perf_counter() - started_at) * 1000, 1),
        "errors": sum(bool(result["errors"]) for result in chunk_results),
        "retries": sum(result["retries"] for result in chunk_results),
        "seq1_first_audio_from_start_ms": chunk_results[0]["first_audio_from_queue_ms"],
        "seq1_ready_from_start_ms": chunk_results[0]["total_from_queue_ms"],
        "chunks": chunk_results,
    }


def unique_sentences(markers: set[int]) -> tuple[int, tuple[str, ...]]:
    marker = 1000 + secrets.randbelow(9000)
    while marker in markers:
        marker = 1000 + secrets.randbelow(9000)
    markers.add(marker)
    sentences = tuple(text + MARKER_SUFFIX.format(marker=marker) for text in SENTENCES)
    if any(not 60 <= len(text) <= 140 for text in sentences):
        raise RuntimeError(f"Unique benchmark sentence length outside 60-140: {[len(s) for s in sentences]}")
    return marker, sentences


def mean_spread(values: list[float]) -> str:
    if not values:
        return "n/a"
    mean = statistics.fmean(values)
    sd = statistics.pstdev(values) if len(values) > 1 else 0.0
    return f"{mean:.0f} +/- {sd:.0f} ms ({min(values):.0f}-{max(values):.0f})"


def print_summary(
    results_by_config: dict[str, list[dict]],
    baseline_by_config: dict[str, list[dict]],
) -> None:
    print("\nSEQ 1 COMPARISON (mean +/- population SD; min-max)")
    print("config | repeated text: first | repeated text: ready | unique text: first | unique text: ready | all chunks ready | errors | retries")
    for config in CONFIGS:
        records = results_by_config[config["name"]]
        baseline_records = baseline_by_config[config["name"]]
        baseline_first = [record["chunks"][0]["first_audio_ms"] for record in baseline_records]
        baseline_ready = [record["chunks"][0]["total_ms"] for record in baseline_records]
        unique_first = [record["seq1_first_audio_from_start_ms"] for record in records]
        unique_ready = [record["seq1_ready_from_start_ms"] for record in records]
        ready = [record["ready_ms"] for record in records]
        errors = sum(record["errors"] for record in records)
        retries = sum(record["retries"] for record in records)
        print(
            f"{config['name']} | {mean_spread(baseline_first)} | {mean_spread(baseline_ready)} "
            f"| {mean_spread(unique_first)} | {mean_spread(unique_ready)} "
            f"| {mean_spread(ready)} | {errors} | {retries}"
        )


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=5, help="complete cycles (minimum 5)")
    parser.add_argument("--timeout", type=float, default=30, help="per-chunk timeout in seconds")
    parser.add_argument(
        "--output", type=Path,
        default=UNIQUE_RUNS_PATH,
        help="JSONL file for every configuration run (default: next to this script)",
    )
    parser.add_argument(
        "--compare", type=Path, default=BASELINE_PATH,
        help="previous repeated-text results JSONL for seq-1 comparison",
    )
    parser.add_argument(
        "--summary-only", action="store_true",
        help="print the summary from an existing JSONL without contacting Edge-TTS",
    )
    args = parser.parse_args()
    if args.rounds < 5:
        parser.error("--rounds must be at least 5")
    invalid_lengths = [len(text) for text in SENTENCES if not 60 <= len(text) <= 140]
    if invalid_lengths:
        raise RuntimeError(f"Benchmark sentences must be 60–140 chars; got {invalid_lengths}")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    results_by_config = {config["name"]: [] for config in CONFIGS}
    baseline_by_config = {config["name"]: [] for config in CONFIGS}
    if args.compare.exists():
        with args.compare.open(encoding="utf-8") as baseline_file:
            for line in baseline_file:
                record = json.loads(line)
                if "config" in record:
                    baseline_by_config[record["config"]["name"]].append(record)
    if args.summary_only:
        with args.output.open(encoding="utf-8") as saved:
            for line in saved:
                record = json.loads(line)
                if "config" in record:
                    results_by_config[record["config"]["name"]].append(record)
        run_counts = [len(results_by_config[config["name"]]) for config in CONFIGS]
        if not run_counts or min(run_counts) == 0:
            parser.error("the JSONL file has no completed benchmark runs")
        print_summary(results_by_config, baseline_by_config)
        print(f"Detailed runs: {args.output.resolve()}")
        return
    with args.output.open("w", encoding="utf-8") as output:
        print(f"python={sys.version.split()[0]} edge_tts={getattr(edge_tts, '__version__', 'unknown')}")
        print(f"rounds={args.rounds} voice={VOICE} base_sentence_lengths={[len(s) for s in SENTENCES]}")
        marker_set: set[int] = set()
        warmup_started = time.perf_counter()
        warmup_marker, warmup_texts = unique_sentences(marker_set)
        warmup = await synthesize(warmup_texts[0], 0, warmup_started, 30)
        warmup_record = {
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
            "event": "unmeasured_warmup",
            "marker": warmup_marker,
            "text": warmup_texts[0],
            "chunk": warmup,
        }
        warmup_line = json.dumps(warmup_record, ensure_ascii=False)
        output.write(warmup_line + "\n")
        output.flush()
        print(warmup_line, flush=True)
        for round_index in range(args.rounds):
            offset = round_index % len(CONFIGS)
            round_configs = CONFIGS[offset:] + CONFIGS[:offset]
            for config in round_configs:
                marker, sentences = unique_sentences(marker_set)
                result = await run_config(config, sentences, marker, args.timeout)
                record = {
                    "timestamp_utc": datetime.now(timezone.utc).isoformat(),
                    "round": round_index + 1,
                    "config": config,
                    **result,
                }
                results_by_config[config["name"]].append(record)
                line = json.dumps(record, ensure_ascii=False)
                output.write(line + "\n")
                output.flush()
                print(line, flush=True)

    print_summary(results_by_config, baseline_by_config)
    print(f"Detailed runs: {args.output.resolve()}")


if __name__ == "__main__":
    asyncio.run(main())
