import os
import logging
import asyncio
from pathlib import Path
from typing import List, Dict, Any, Optional

logger = logging.getLogger(__name__)


async def list_vector_stores(openai_client) -> List[Dict[str, Any]]:
    """
    Возвращает список всех доступных Vector Stores из аккаунта OpenAI.
    """
    try:
        stores_page = await openai_client.vector_stores.list(limit=50)
        result = []
        for store in stores_page.data:
            counts = getattr(store, "file_counts", None)
            file_counts_dict = {
                "in_progress": getattr(counts, "in_progress", 0) if counts else 0,
                "completed": getattr(counts, "completed", 0) if counts else 0,
                "failed": getattr(counts, "failed", 0) if counts else 0,
                "cancelled": getattr(counts, "cancelled", 0) if counts else 0,
                "total": getattr(counts, "total", 0) if counts else 0,
            }
            result.append({
                "id": store.id,
                "name": store.name or "Без названия",
                "created_at": getattr(store, "created_at", 0),
                "status": getattr(store, "status", "completed"),
                "usage_bytes": getattr(store, "usage_bytes", 0),
                "file_counts": file_counts_dict,
            })
        return result
    except Exception as e:
        logger.error(f"[VectorStore] List stores error: {e}")
        return []


async def create_vector_store(openai_client, name: str = "AVARA Knowledge Base") -> Dict[str, Any]:
    """
    Создает новое векторное хранилище с указанным именем.
    """
    try:
        clean_name = name.strip() or "Новая база знаний"
        store = await openai_client.vector_stores.create(
            name=clean_name,
            expires_after={"anchor": "last_active_at", "days": 365}
        )
        logger.info(f"[VectorStore] Created new store: {store.id} ('{clean_name}')")
        return {
            "status": "ok",
            "id": store.id,
            "name": store.name,
            "created_at": getattr(store, "created_at", 0),
        }
    except Exception as e:
        logger.error(f"[VectorStore] Create store error: {e}")
        return {"status": "error", "message": str(e)}


async def create_or_get_vector_store(openai_client, store_name: str = "AVARA Knowledge Base") -> str:
    """
    Legacy helper: находит существующий ID или создает новый.
    """
    existing_id = os.getenv("OPENAI_VECTOR_STORE_ID", "").strip()
    if existing_id:
        try:
            store = await openai_client.vector_stores.retrieve(existing_id)
            logger.info(f"[VectorStore] Using existing: {store.id}")
            return store.id
        except Exception:
            logger.warning(f"[VectorStore] ID {existing_id} not found, creating new")

    res = await create_vector_store(openai_client, store_name)
    if res.get("status") != "error":
        return res["id"]
    raise RuntimeError(res.get("message", "Failed to create vector store"))


async def delete_vector_store(openai_client, vector_store_id: str) -> Dict[str, Any]:
    """
    Удаляет векторное хранилище и все прикрепленные к нему файлы из OpenAI Files API.
    """
    try:
        # 1. Удаляем прикрепленные файлы
        try:
            files_page = await openai_client.vector_stores.files.list(vector_store_id=vector_store_id)
            for f in files_page.data:
                try:
                    await openai_client.vector_stores.files.delete(
                        vector_store_id=vector_store_id,
                        file_id=f.id
                    )
                    await openai_client.files.delete(f.id)
                except Exception as fe:
                    logger.warning(f"[VectorStore] Failed to delete file {f.id}: {fe}")
        except Exception as e:
            logger.warning(f"[VectorStore] Failed listing files for cleanup: {e}")

        # 2. Удаляем само хранилище
        deleted = await openai_client.vector_stores.delete(vector_store_id=vector_store_id)
        logger.info(f"[VectorStore] Deleted store: {vector_store_id}")
        return {"status": "ok", "deleted_id": vector_store_id}
    except Exception as e:
        logger.error(f"[VectorStore] Delete store error: {e}")
        return {"status": "error", "message": str(e)}


async def list_store_files_with_details(openai_client, vector_store_id: str) -> List[Dict[str, Any]]:
    """
    Возвращает список файлов хранилища с именами, размером и статусом индексации.
    """
    try:
        vs_files_page = await openai_client.vector_stores.files.list(
            vector_store_id=vector_store_id,
            limit=100
        )
        
        # Получаем общий список файлов для быстрого сопоставления ID -> Имя
        name_map = {}
        try:
            all_files = await openai_client.files.list(purpose="user_data")
            for f in all_files.data:
                name_map[f.id] = f.filename
        except Exception:
            pass

        results = []
        for vf in vs_files_page.data:
            filename = name_map.get(vf.id)
            if not filename:
                try:
                    single_file = await openai_client.files.retrieve(vf.id)
                    filename = getattr(single_file, "filename", vf.id)
                    name_map[vf.id] = filename
                except Exception:
                    filename = vf.id

            results.append({
                "id": vf.id,
                "filename": filename,
                "status": getattr(vf, "status", "completed"),
                "size_bytes": getattr(vf, "usage_bytes", 0),
                "created_at": getattr(vf, "created_at", 0),
                "last_error": getattr(vf, "last_error", None)
            })
        return results
    except Exception as e:
        logger.error(f"[VectorStore] List files error: {e}")
        return []


async def upload_file_bytes_to_store(
    openai_client,
    file_bytes: bytes,
    filename: str,
    vector_store_id: str
) -> Dict[str, Any]:
    """
    Загружает байты файла в Files API и прикрепляет к Vector Store с отслеживанием статуса.
    """
    try:
        # 1. Загрузка в Files API
        uploaded = await openai_client.files.create(
            file=(filename, file_bytes),
            purpose="user_data"
        )
        file_id = uploaded.id

        # 2. Прикрепление к Vector Store
        await openai_client.vector_stores.files.create(
            vector_store_id=vector_store_id,
            file_id=file_id
        )

        # 3. Опрос статуса индексации (до 45 секунд)
        final_status = "in_progress"
        for _ in range(22):
            vs_file = await openai_client.vector_stores.files.retrieve(
                vector_store_id=vector_store_id,
                file_id=file_id
            )
            final_status = vs_file.status
            if final_status in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(2)

        logger.info(f"[VectorStore] Uploaded '{filename}' (ID: {file_id}) to {vector_store_id}, status={final_status}")
        return {
            "status": "ok",
            "file_id": file_id,
            "filename": filename,
            "indexing_status": final_status,
            "message": f"Файл '{filename}' успешно загружен и обработан." if final_status == "completed" else f"Файл '{filename}' загружен, статус индексации: {final_status}"
        }
    except Exception as e:
        logger.error(f"[VectorStore] Upload bytes error for '{filename}': {e}")
        return {"status": "error", "message": str(e), "filename": filename}


async def upload_file_to_vector_store(openai_client, file_path: str, vector_store_id: str) -> dict:
    """
    Загрузка файла по локальному пути (обратная совместимость).
    """
    p = Path(file_path)
    if not p.exists():
        return {"status": "error", "message": f"Файл не найден: {file_path}"}
    with open(p, "rb") as f:
        content = f.read()
    return await upload_file_bytes_to_store(openai_client, content, p.name, vector_store_id)


async def delete_file_from_store(openai_client, vector_store_id: str, file_id: str) -> Dict[str, Any]:
    """
    Удаляет файл из векторного хранилища и из Files API.
    """
    try:
        await openai_client.vector_stores.files.delete(
            vector_store_id=vector_store_id,
            file_id=file_id
        )
        try:
            await openai_client.files.delete(file_id)
        except Exception as e:
            logger.warning(f"[VectorStore] Could not delete file {file_id} from Files API: {e}")

        logger.info(f"[VectorStore] Deleted file {file_id} from store {vector_store_id}")
        return {"status": "ok", "file_id": file_id}
    except Exception as e:
        logger.error(f"[VectorStore] Delete file error {file_id}: {e}")
        return {"status": "error", "message": str(e)}


async def list_vector_store_files(openai_client, vector_store_id: str) -> list:
    """
    Legacy helper: список ID файлов.
    """
    try:
        files = await openai_client.vector_stores.files.list(vector_store_id=vector_store_id)
        return [{"id": f.id, "status": f.status} for f in files.data]
    except Exception as e:
        logger.error(f"[VectorStore] List error: {e}")
        return []


async def delete_old_files(openai_client, vector_store_id: str) -> int:
    """
    Legacy helper: удалить все файлы из хранилища.
    """
    files = await list_vector_store_files(openai_client, vector_store_id)
    deleted = 0
    for f in files:
        res = await delete_file_from_store(openai_client, vector_store_id, f["id"])
        if res.get("status") == "ok":
            deleted += 1
    logger.info(f"[VectorStore] Deleted {deleted} files from store {vector_store_id}")
    return deleted
