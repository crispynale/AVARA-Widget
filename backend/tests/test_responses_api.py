import asyncio
import json
import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

def test_function_registry_schema():
    """Все функции в реестре должны иметь strict=True и additionalProperties=False."""
    from functions.tools_registry import AVARA_FUNCTION_TOOLS
    for tool in AVARA_FUNCTION_TOOLS:
        assert tool.get("strict") == True, f"{tool['name']} missing strict=True"
        params = tool.get("parameters", {})
        assert params.get("additionalProperties") == False, \
            f"{tool['name']} missing additionalProperties=False"

def test_function_executor_qr():
    """generate_qr_code должен вернуть qr_token в JSON."""
    from functions.function_executor import execute_function
    result = asyncio.run(
        execute_function("generate_qr_code", '{"content": "https://example.com", "label": "Test"}')
    )
    data = json.loads(result)
    assert "qr_token" in data

def test_function_executor_slots():
    from functions.function_executor import execute_function
    result = asyncio.run(
        execute_function("check_available_slots", '{"service_type": "therapist", "date": null}')
    )
    data = json.loads(result)
    assert data["status"] == "ok"
    assert len(data["available_slots"]) > 0

def test_function_executor_unknown():
    from functions.function_executor import execute_function
    result = asyncio.run(
        execute_function("nonexistent_tool", '{}')
    )
    data = json.loads(result)
def test_strip_citations():
    """Проверяет что сноски вида 【4:0†Hospital.md】 удаляются из текста."""
    from server import strip_markdown_links_for_tts
    import re
    raw = "Врач Иванов принимает в 204 кабинете【4:0†Hospital.md】. Записаться можно онлайн."
    cleaned_tts = strip_markdown_links_for_tts(raw)
    assert "【" not in cleaned_tts
    assert "Hospital.md" not in cleaned_tts
    assert "Врач Иванов принимает в 204 кабинете. Записаться можно онлайн." == cleaned_tts

if __name__ == "__main__":
    test_function_registry_schema()
    test_function_executor_qr()
    test_function_executor_slots()
    test_function_executor_unknown()
    test_strip_citations()
    print("All tools executor tests passed!")
