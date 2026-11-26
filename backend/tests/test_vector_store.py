"""
Тест что vector store manager корректно инициализируется и содержит все функции.
НЕ делает реальных API вызовов — только проверяет импорты и структуру.
"""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

def test_vector_store_manager_imports():
    from functions.vector_store_manager import (
        list_vector_stores,
        create_vector_store,
        create_or_get_vector_store,
        delete_vector_store,
        list_store_files_with_details,
        upload_file_bytes_to_store,
        upload_file_to_vector_store,
        delete_file_from_store,
        list_vector_store_files,
        delete_old_files
    )
    assert callable(list_vector_stores)
    assert callable(create_vector_store)
    assert callable(delete_vector_store)
    assert callable(list_store_files_with_details)
    assert callable(upload_file_bytes_to_store)
    assert callable(delete_file_from_store)
    print("PASS: vector_store_manager imports & callables OK")

def test_env_variable():
    """Проверяет что OPENAI_VECTOR_STORE_ID читается корректно."""
    store_id = os.getenv("OPENAI_VECTOR_STORE_ID", "").strip() or None
    if store_id:
        assert store_id.startswith("vs_"), f"Unexpected format: {store_id}"
        print(f"PASS: OPENAI_VECTOR_STORE_ID found: {store_id}")
    else:
        print("INFO: OPENAI_VECTOR_STORE_ID not set (OK for first run)")

if __name__ == "__main__":
    test_vector_store_manager_imports()
    test_env_variable()
    print("All vector store tests passed!")
