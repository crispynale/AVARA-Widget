"""Golden set тест для проверки качества RAG после reindex."""
import sys
import os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from rag_manager import RagManager
from intent_router import intent_router

GOLDEN_SET = [
    {"query": "где терапевты", "must_contain": ["терапевт"]},
    {"query": "кто работает хирургом", "must_contain": ["хирург"]},
    {"query": "расписание рентгена", "must_contain": ["рентген"]},
    {"query": "как записаться к врачу", "must_contain": ["запис"]},
    {"query": "в каком кабинете терапевт", "must_contain": ["cabinet"]},
    {"query": "привет", "expect_no_rag": True},
    {"query": "ок", "expect_no_rag": True},
    {"query": "понятно", "expect_no_rag": True},
]

def test_all():
    rag = RagManager()
    
    # Initialize components
    intent_router.initialize()
    import asyncio
    asyncio.run(rag.ensure_ready())

    passed = 0
    failed = 0

    for item in GOLDEN_SET:
        query = item["query"]

        if item.get("expect_no_rag"):
            result = intent_router.needs_rag(query)
            if not result:
                print(f"  PASS (no-rag): '{query}'")
                passed += 1
            else:
                print(f"  FAIL (no-rag): '{query}' — вернул True, ожидался False")
                failed += 1
            continue

        context = rag.query(query, k=20)
        context_lower = context.lower()
        ok = all(kw in context_lower for kw in item["must_contain"])
        if ok:
            print(f"  PASS: '{query}'")
            passed += 1
        else:
            missing = [kw for kw in item["must_contain"] if kw not in context_lower]
            print(f"  FAIL: '{query}' — не найдено: {missing}")
            print(f"    Context preview: {context[:200]}")
            failed += 1

    print(f"\nРезультат: {passed} pass / {failed} fail из {len(GOLDEN_SET)}")
    assert failed == 0, f"{failed} тест(ов) упали"

if __name__ == "__main__":
    test_all()
