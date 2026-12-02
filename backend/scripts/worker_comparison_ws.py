from __future__ import annotations
import asyncio, base64, json, os, re, socket, subprocess, sys, time, urllib.request
from pathlib import Path
import websockets

BACKEND = Path(__file__).resolve().parents[1]
PYTHON = sys.executable
BUDGET = BACKEND / "scripts" / ".edge_ws_budget_count"
LOCK = BACKEND / "scripts" / ".edge_ws_budget_lock"
MAX_SYNTHS = 40
BITRATE_BPS = 48_000
ANSWER = [
    "Сегодня исследовательская группа завершила анализ рынка и представила подробный отчёт о новых музыкальных сервисах.",
    "Специалисты сравнили несколько моделей, проверили отзывы пользователей и выделили наиболее востребованные функции.",
    "По итогам встречи команда согласовала сроки запуска, распределила задачи и подготовила план дальнейшей работы.",
    "Дополнительные сведения опубликуют на официальном сайте после завершения проверки всех исходных данных.",
]

def reserve_synthesis_slot(counter_path: Path, lock_path: Path) -> int:
    import msvcrt
    with lock_path.open("r+b") as lock_file:
        lock_file.seek(0)
        msvcrt.locking(lock_file.fileno(), msvcrt.LK_LOCK, 1)
        try:
            count = int(counter_path.read_text(encoding="ascii") or "0")
            if count >= MAX_SYNTHS:
                raise RuntimeError("Edge verification budget (40 syntheses) exhausted")
            count += 1
            counter_path.write_text(str(count), encoding="ascii")
            return count
        finally:
            lock_file.seek(0)
            msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)

async def serve(workers: int, port: int, counter_path: Path, lock_path: Path):
    import edge_tts, server, uvicorn
    original_communicate = edge_tts.Communicate
    class BudgetedCommunicate:
        def __init__(self, *args, **kwargs): self.inner = original_communicate(*args, **kwargs)
        async def stream(self):
            reserve_synthesis_slot(counter_path, lock_path)
            async for event in self.inner.stream(): yield event
    edge_tts.Communicate = BudgetedCommunicate
    async def fixed_llm_answer(**_kwargs):
        for sentence in ANSWER: yield sentence
    server.app_logic.ask_query = fixed_llm_answer
    config = uvicorn.Config(server.app, host="127.0.0.1", port=port, log_level="info", lifespan="off")
    await uvicorn.Server(config).serve()

def reserve_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0)); return sock.getsockname()[1]

def wait_ready(process, port, log_path):
    deadline=time.monotonic()+30; url=f"http://127.0.0.1:{port}/status"
    while time.monotonic()<deadline:
        if process.poll() is not None: raise RuntimeError(f"Backend exited {process.returncode}; see {log_path}")
        try:
            with urllib.request.urlopen(url, timeout=0.5) as response:
                if response.status==200: return
        except Exception: time.sleep(0.2)
    raise TimeoutError(f"Backend was not ready; see {log_path}")

async def query(port, request_id):
    started=time.perf_counter(); received=[]
    async with websockets.connect(f"ws://127.0.0.1:{port}/ws/chat",open_timeout=10,close_timeout=5) as ws:
        await ws.send(json.dumps({"type":"query","request_id":request_id,
            "text":"Пожалуйста, расскажи результат проверки.",
            "settings":{"ttsMode":"edge-tts","language":"RU","edgeVoice":"ru-RU-SvetlanaNeural","ragProvider":"openai","model":"gpt-4o"}},ensure_ascii=False))
        while True:
            msg=json.loads(await ws.recv()); msg["_at"]=time.perf_counter()-started
            if msg.get("type") in {"audio_chunk","audio_skip","audio_done"}: received.append(msg)
            if msg.get("type")=="audio_done": break
    chunks=[m for m in received if m["type"]=="audio_chunk"]
    skips=[m for m in received if m["type"]=="audio_skip"]
    pauses=[]
    for prev,current in zip(chunks,chunks[1:]):
        duration=len(base64.b64decode(prev["audio"]))*8/BITRATE_BPS
        gap=current["_at"]-prev["_at"]
        pause=max(0.0,gap-duration)
        if pause>0.01: pauses.append({"after_seq":prev.get("seq"),"gap_s":round(gap,3),"estimated_audio_s":round(duration,3),"pause_s":round(pause,3)})
    return {"request_id":request_id,"chunks":chunks,"skips":skips,
        "done":next((m for m in received if m["type"]=="audio_done"),None),
        "first_audio_chunk_s":round(chunks[0]["_at"],3) if chunks else None,
        "total_s":round(received[-1]["_at"],3) if received else round(time.perf_counter()-started,3),
        "estimated_pauses":pauses,
        "wire_summary":[{k:m.get(k) for k in ("type","seq","partIndex","partCount") if k in m} for m in received]}

def parse_log(path):
    text=path.read_text(encoding="utf-8",errors="replace")
    queued=set(); first=set()
    for line in text.splitlines():
        m=re.search(r"seq=(\d+) event=edge_queued",line)
        if m: queued.add(int(m.group(1)))
        m=re.search(r"seq=(\d+) event=edge_recovery_success stage=primary",line)
        if m: first.add(int(m.group(1)))
    closed=[line.strip() for line in text.splitlines() if "ConnectionClosedBeforeAudio" in line]
    closed_skips=[line for line in text.splitlines() if "event=audio_skip" in line and "reason_type=ConnectionClosedBeforeAudio" in line]
    return {"queued_count":len(queued),"first_attempt_count":len(first),"closed_errors":closed,"closed_skips":closed_skips}

def run_one(workers,index):
    port=reserve_port(); log_path=BACKEND/"scripts"/f"edge_ws_workers_{workers}_run_{index}.log"
    env=os.environ.copy(); env.update(EDGE_TTS_WORKERS=str(workers),EDGE_TTS_STAGGER_MS="0",EDGE_TTS_FALLBACK_VOICE="primary",PYTHONPATH=str(BACKEND))
    with log_path.open("w",encoding="utf-8",buffering=1) as output:
        process=subprocess.Popen([PYTHON,str(Path(__file__).resolve()),"--server",str(workers),str(port),str(BUDGET),str(LOCK)],cwd=BACKEND,env=env,stdout=output,stderr=subprocess.STDOUT)
        try:
            wait_ready(process,port,log_path); result=asyncio.run(query(port,f"worker-check-{index}-{workers}"))
        finally:
            process.terminate()
            try: process.wait(timeout=8)
            except subprocess.TimeoutExpired: process.kill(); process.wait(timeout=5)
    info=parse_log(log_path)
    result.update({"workers":workers,"chunk_count":info["queued_count"],"first_attempt_passed":info["first_attempt_count"],
        "audio_skip_count":len(result["skips"]),"connection_closed_error_count":len(info["closed_errors"]),
        "connection_closed_skip_count":len(info["closed_skips"]),"synthesis_count_total":int(BUDGET.read_text(encoding="ascii") or "0"),
        "log_path":str(log_path)})
    result["chunks"]=[{k:m.get(k) for k in ("seq","partIndex","partCount") if k in m} for m in result.pop("chunks")]
    result["skips"]=[{k:m.get(k) for k in ("seq","reason") if k in m} for m in result.pop("skips")]
    result["done"]={k:result["done"].get(k) for k in ("type","lastSeq")} if result.get("done") else None
    return result

def main():
    if len(sys.argv)>1 and sys.argv[1]=="--server":
        workers,port,counter,lock=int(sys.argv[2]),int(sys.argv[3]),Path(sys.argv[4]),Path(sys.argv[5])
        asyncio.run(serve(workers,port,counter,lock)); return
    BUDGET.write_text("0",encoding="ascii"); LOCK.write_bytes(b"0")
    results=[]
    for index,workers in enumerate([1,2,1,2],start=1):
        row=run_one(workers,index); results.append(row)
        print(json.dumps(row,ensure_ascii=False,indent=2),flush=True)
        if index<=2 and row["connection_closed_skip_count"]>row["chunk_count"]/2:
            print("STOP: more than half of chunks in first two requests skipped with ConnectionClosedBeforeAudio.",flush=True); break
        if row["synthesis_count_total"]>=MAX_SYNTHS:
            print("STOP: 40-synthesis verification budget reached.",flush=True); break
        if index<4:
            print("PAUSE 20 seconds before the next request",flush=True); time.sleep(20)
    print("FINAL_RESULTS",json.dumps(results,ensure_ascii=False),flush=True)
    BUDGET.unlink(missing_ok=True); LOCK.unlink(missing_ok=True)

if __name__=="__main__": main()
