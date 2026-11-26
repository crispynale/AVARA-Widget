import os
import glob
import logging
import re
import shutil
import time
from typing import Any, List, Optional, Tuple
from abc import ABC, abstractmethod

from langchain_community.vectorstores import FAISS
from langchain_core.documents import Document
from langchain_huggingface import HuggingFaceEmbeddings
from azure.core.credentials import AzureKeyCredential # type: ignore
from azure.search.documents import SearchClient # type: ignore

logger = logging.getLogger(__name__)

try:
    from rank_bm25 import BM25Okapi
    _BM25_AVAILABLE = True
except ImportError:
    _BM25_AVAILABLE = False


DEFAULT_EMBEDDING_MODEL = "intfloat/multilingual-e5-small"
SPECIALIZATIONS = (
    "терапевт",
    "невролог",
    "кардиолог",
    "хирург",
    "лор",
    "офтальмолог",
    "педиатр",
    "гинеколог",
    "эндокринолог",
)


# === 2а. Абстрактные chunker-ы ===

class BaseChunker(ABC):
    @abstractmethod
    def chunk(self, text: str, source: str) -> list[dict]:
        """Возвращает список {"text": str, "source": str, "metadata": dict}"""

class MarkdownBlockChunker(BaseChunker):
    """Текущая логика: split по 'type: doctor' / 'type: service'"""
    def chunk(self, text: str, source: str) -> list[dict]:
        parts = re.split(r"\n\s*\n\s*(?=type:\s*\w+)", text.strip())
        blocks = [p.strip() for p in parts if re.search(r"^type:\s*\w+", p.strip(), re.M)]
        
        results = []
        for block in blocks:
            metadata = {"source": source}
            for line in block.split("\n"):
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                if ":" in line:
                    k, v = line.split(":", 1)
                    k = k.strip()
                    if k:
                        metadata[k] = v.strip()
            results.append({
                "text": block,
                "source": source,
                "metadata": metadata
            })
        return results

class PlainTextChunker(BaseChunker):
    """Split по двойному \n, fallback для любого текста"""
    def chunk(self, text: str, source: str) -> list[dict]:
        paragraphs = [p.strip() for p in text.split("\n\n") if len(p.strip()) > 30]
        return [{"text": p, "source": source, "metadata": {"source": source}} for p in paragraphs]

class JSONChunker(BaseChunker):
    """Split по top-level ключам JSON"""
    def chunk(self, text: str, source: str) -> list[dict]:
        import json
        try:
            data = json.loads(text)
            if isinstance(data, list):
                return [{"text": json.dumps(item, ensure_ascii=False), "source": source, "metadata": {"source": source}} for item in data]
              
            elif isinstance(data, dict):
                return [{"text": f"{k}: {json.dumps(v, ensure_ascii=False)}", "source": source, "metadata": {"source": source, "key": k}} for k, v in data.items()]
        except:
            return PlainTextChunker().chunk(text, source)
        return []

def get_chunker(path: str, text: str) -> BaseChunker:
    """Автовыбор chunker по расширению и содержимому"""
    if path.endswith(".json"):
        return JSONChunker()
    if path.endswith(".md") and "type: " in text:
        return MarkdownBlockChunker()
    return PlainTextChunker()


class RagManager:
    def __init__(self, data_dir="data", model_name=DEFAULT_EMBEDDING_MODEL):
        _base = os.path.dirname(os.path.abspath(__file__))
        self.data_dir = os.path.abspath(data_dir if os.path.isabs(data_dir) else os.path.join(_base, data_dir))
        self.model_name = model_name
        self.vector_store = None
        self.embeddings = None
        self._indexed_docs: List[Document] = []
        self._bm25: Optional[Any] = None
        self._loading = False
        self._warmed_up = False
        self._ready_lock: Optional[Any] = None
        self.device = "cpu"
        
        logger.info(
            f"[RAG] Initialized (lazy load) device={self.device}, "
            f"data_dir={self.data_dir}, model={self.model_name}"
        )
        
        # Azure Search caching
        self._azure_search_client = None
        self._az_params = {"endpoint": "", "key": "", "index": ""}
        
        if not os.path.exists(self.data_dir):
            os.makedirs(self.data_dir)

        # FlashRank reranker — загружается лениво при первом вызове query()
        self._reranker = None
        self._reranker_loaded = False

    def _get_ready_lock(self):
        import asyncio
        if self._ready_lock is None:
            self._ready_lock = asyncio.Lock()
        return self._ready_lock

    def _ensure_reranker(self):
        """FlashRank загружается лениво, только при первом реальном запросе local/azure."""
        if self._reranker_loaded:
            return
        self._reranker_loaded = True
        try:
            from flashrank import Ranker
            self._reranker = Ranker(model_name="ms-marco-MiniLM-L-12-v2", cache_dir="/tmp/flashrank")
            logger.info("[RAGManager] FlashRank reranker loaded (lazy)")
        except ImportError:
            logger.warning("[RAGManager] flashrank not installed, reranking disabled")

    def _uses_e5(self) -> bool:
        return "e5" in self.model_name.lower()

    def _embedding_query(self, text: str) -> str:
        if self._uses_e5():
            return f"query: {text}"
        return text

    def _embedding_passage(self, text: str) -> str:
        if self._uses_e5():
            return f"passage: {text}"
        return text

    async def ensure_ready(self):
        import asyncio
        lock = self._get_ready_lock()
        async with lock:
            if not self.vector_store:
                if self._loading:
                    while self._loading:
                        await asyncio.sleep(0.05)
                else:
                    self._loading = True
                    try:
                        await asyncio.to_thread(self.load_documents)
                        logger.info(
                            f"[RAG] Startup ready: docs={len(self._indexed_docs)}, "
                            f"vector_store={'yes' if self.vector_store else 'no'}"
                        )
                    except Exception as e:
                        logger.error(f"[RAG] ensure_ready failed: {e}")
                    finally:
                        self._loading = False

            if self.embeddings and not self._warmed_up:
                await asyncio.to_thread(
                    self.embeddings.embed_query,
                    self._embedding_query("прогрев")
                )
                self._warmed_up = True
                logger.info("[RAG] Embedding model warmed up")

    def _index_cache_path(self) -> str:
        model_slug = self.model_name.replace("/", "_").replace("\\", "_")
        return os.path.join(self.data_dir, f".faiss_index_{model_slug}")

    def _init_embeddings(self):
        if self.embeddings:
            return
        logger.info(f"[RAG] Loading embeddings: {self.model_name} on {self.device}")
        self.embeddings = HuggingFaceEmbeddings(
            model_name=self.model_name,
            model_kwargs={"device": self.device},
            encode_kwargs={"normalize_embeddings": True},
        )

    def _tokenize(self, text: str) -> List[str]:
        return re.findall(r"\w+", text.lower(), flags=re.UNICODE)

    def _build_bm25(self, documents: List[Document]):
        if not _BM25_AVAILABLE or not documents:
            self._bm25 = None
            if not _BM25_AVAILABLE:
                logger.warning("[RAG] rank_bm25 not installed — vector-only search")
            return
        corpus = [self._tokenize(d.page_content) for d in documents]
        self._bm25 = BM25Okapi(corpus)
        logger.info(f"[RAG] BM25 index built over {len(documents)} documents")

    def _docs_from_store(self) -> List[Document]:
        if not self.vector_store:
            return []
        return list(self.vector_store.docstore._dict.values())

    def invalidate_index(self):
        index_path = self._index_cache_path()
        if os.path.exists(index_path):
            shutil.rmtree(index_path)
            logger.info(f"[RAG] Deleted index cache at {index_path}")

    def rebuild_index(self):
        """Force full re-index (e.g. after Hospital.md edit)."""
        self.invalidate_index()
        self._purge_legacy_index_caches()
        self.vector_store = None
        self._indexed_docs = []
        self._bm25 = None
        self._warmed_up = False
        self.load_documents(force_rebuild=True)

    def _purge_legacy_index_caches(self):
        """Remove caches from older embedding models."""
        for name in os.listdir(self.data_dir):
            if name.startswith(".faiss_index"):
                path = os.path.join(self.data_dir, name)
                if path != self._index_cache_path() and os.path.isdir(path):
                    shutil.rmtree(path)
                    logger.info(f"[RAG] Removed legacy cache {path}")

    def load_documents(self, force_rebuild: bool = False):
        """Load or build FAISS index."""
        import gc
        t0 = time.perf_counter()
        index_path = self._index_cache_path()
        self._init_embeddings()

        if (
            not force_rebuild
            and os.path.isdir(index_path)
            and os.path.exists(os.path.join(index_path, "index.faiss"))
        ):
            try:
                self.vector_store = FAISS.load_local(
                    index_path,
                    self.embeddings,
                    allow_dangerous_deserialization=True,
                )
                self._indexed_docs = self._docs_from_store()
                self._build_bm25(self._indexed_docs)
                elapsed = time.perf_counter() - t0
                logger.info(
                    f"[RAG] Loaded cached index: {len(self._indexed_docs)} documents "
                    f"from {index_path} in {elapsed:.2f}s"
                )
                return
            except Exception as e:
                logger.warning(f"[RAG] Cache load failed, rebuilding: {e}")

        self.vector_store = None
        self._indexed_docs = []
        self._bm25 = None
        gc.collect()

        all_files = (
            glob.glob(os.path.join(self.data_dir, "*.txt"))
            + glob.glob(os.path.join(self.data_dir, "*.md"))
            + glob.glob(os.path.join(self.data_dir, "*.json"))
        )

        if not all_files:
            logger.warning(f"[RAG] No files found in {self.data_dir}")
            return

        documents: List[Document] = []
        for file_path in all_files:
            try:
                with open(file_path, "r", encoding="utf-8") as f:
                    text = f.read()
                chunker = get_chunker(file_path, text)
                logger.info(f"[RAG] Chunking {file_path} using {chunker.__class__.__name__}")
                chunks = chunker.chunk(text, file_path)
                for c in chunks:
                    documents.append(Document(
                        page_content=c["text"],
                        metadata=c.get("metadata", {"source": file_path})
                    ))
            except Exception as e:
                logger.error(f"[RAG] Failed to parse file {file_path}: {e}")

        if not documents:
            logger.warning("[RAG] No documents produced.")
            return

        if self._uses_e5():
            for doc in documents:
                doc.page_content = self._embedding_passage(doc.page_content)

        self.vector_store = FAISS.from_documents(documents, self.embeddings)
        self._indexed_docs = documents
        self._build_bm25(documents)

        self.vector_store.save_local(index_path)
        elapsed = time.perf_counter() - t0
        logger.info(
            f"[RAG] Loaded {len(documents)} documents from {len(all_files)} files "
            f"(indexed to {index_path}) in {elapsed:.2f}s"
        )

    def _filter_by_metadata(self, query: str, docs: List[Document]) -> List[Document]:
        """Filter by current query only (services / surname / specialization)."""
        q = query.lower()

        service_words = ("рентген", "узи", "анализ", "экг")
        if any(w in q for w in service_words):
            filtered = [d for d in self._indexed_docs if d.metadata.get("type") == "service"]
            for w in service_words:
                if w in q:
                    narrowed = [
                        d
                        for d in filtered
                        if w in (d.metadata.get("name") or "").lower()
                        or w in d.page_content.lower()
                    ]
                    if narrowed:
                        filtered = narrowed
                        break
            if filtered:
                logger.info(f"[RAG] Metadata filter type=service → {len(filtered)} docs")
                return filtered

        for doc in self._indexed_docs:
            name = doc.metadata.get("name", "").lower()
            if not name:
                continue
            parts = [p for p in name.split() if len(p) > 2]
            if any(part in q for part in parts):
                filtered = [
                    d
                    for d in self._indexed_docs
                    if d.metadata.get("name", "").lower() == name
                ]
                logger.info(
                    f"[RAG] Metadata filter name={doc.metadata.get('name')} → {len(filtered)} docs"
                )
                return filtered

        specs = (
            "терапевт",
            "невролог",
            "гинеколог",
            "хирург",
            "лор",
            "кардиолог",
        )
        for s in specs:
            if s in q:
                filtered = [
                    d for d in self._indexed_docs if d.metadata.get("specialization") == s
                ]
                if filtered:
                    logger.info(
                        f"[RAG] Metadata filter specialization={s} → {len(filtered)} docs"
                    )
                    return filtered

        return docs

    def _hybrid_search(self, text: str, k: int) -> List[Document]:
        """70% vector + 30% BM25 over whole-record documents."""
        fetch_k = min(max(k, 1), len(self._indexed_docs))
        query_text = self._embedding_query(text)
        results_with_scores = self.vector_store.similarity_search_with_score(
            query_text, k=fetch_k
        )
        logger.info(f"[RAG] scores: {[round(s, 2) for _, s in results_with_scores]}")

        combined: dict = {}
        content_to_idx = {d.page_content: i for i, d in enumerate(self._indexed_docs)}

        for doc, vscore in results_with_scores:
            idx = content_to_idx.get(doc.page_content)
            if idx is None:
                continue
            # L2 distance: lower score means more similar. E5 normalized embeddings score usually in [0, 2]
            # Convert score to similarity metric: 1 / (1 + distance)
            vec_score = 1.0 / (1.0 + float(vscore))
            combined[idx] = combined.get(idx, 0.0) + 0.7 * vec_score

        if self._bm25 and self._indexed_docs:
            bm25_scores = self._bm25.get_scores(self._tokenize(text))
            max_bm = max(bm25_scores) if len(bm25_scores) and max(bm25_scores) > 0 else 1.0
            top_bm = sorted(enumerate(bm25_scores), key=lambda x: -x[1])[:fetch_k]
            for idx, bscore in top_bm:
                combined[idx] = combined.get(idx, 0.0) + 0.3 * (float(bscore) / max_bm)

        if not combined:
            return [doc for doc, _ in results_with_scores]

        ranked = sorted(combined.items(), key=lambda x: -x[1])[:k]
        results = [self._indexed_docs[i] for i, _ in ranked]
        if not results:
            results = [doc for doc, _ in results_with_scores]
        return self._filter_by_metadata(text, results)

    def unload_local(self):
        if self.vector_store or self.embeddings:
            logger.info("Unloading local RAG (FAISS & Embeddings)...")
            self.vector_store = None
            self.embeddings = None
            self._indexed_docs = []
            self._bm25 = None
            self._warmed_up = False
            import gc
            gc.collect()

    def _format_doc(self, doc: Document) -> str:
        meta = doc.metadata
        header_parts = []
        for key in ("type", "name", "specialization", "cabinet", "schedule", "department"):
            val = meta.get(key)
            if val:
                header_parts.append(f"{key}: {val}")
        header = "\n".join(header_parts)
        if header:
            return f"{header}\n{doc.page_content}"
        return doc.page_content

    def query(
        self,
        text: str,
        k: int = 8,
        provider: str = "local",
        azure_endpoint: str = "",
        azure_key: str = "",
        azure_index: str | None = None,
    ) -> str:
        if provider == "azure" and azure_endpoint and azure_key:
            try:
                if azure_index is None:
                    from config.loader import get_azure_index_name
                    azure_index = get_azure_index_name()

                if (
                    not self._azure_search_client
                    or self._az_params["endpoint"] != azure_endpoint
                    or self._az_params["key"] != azure_key
                    or self._az_params["index"] != azure_index
                ):
                    logger.info(f"Initializing/Updating Azure Search Client for index: {azure_index}")
                    credential = AzureKeyCredential(azure_key)
                    self._azure_search_client = SearchClient(
                        endpoint=azure_endpoint,
                        index_name=azure_index,
                        credential=credential,
                    )
                    self._az_params = {
                        "endpoint": azure_endpoint,
                        "key": azure_key,
                        "index": azure_index,
                    }

                from config.loader import get_azure_content_field
                content_field = get_azure_content_field()

                try:
                    results = self._azure_search_client.search(
                        search_text=text,
                        top=k,
                        select=[content_field, "blob_url"],
                    )
                except Exception as select_error:
                    logger.warning(
                        f"[Azure RAG] select=[{content_field}] failed ({select_error}), "
                        f"retrying without select"
                    )
                    results = self._azure_search_client.search(search_text=text, top=k)

                formatted_chunks = []
                for doc in results:
                    content = (
                        doc.get(content_field, "")
                        or doc.get("snippet", "")
                        or doc.get("content", "")
                        or doc.get("chunk", "")
                    )
                    if not content:
                        continue
                    formatted_chunks.append(str(content))

                logger.info(
                    f"[Azure RAG] Retrieved {len(formatted_chunks)} chunks, "
                    f"total context length={sum(len(c) for c in formatted_chunks)}"
                )

                return "\n\n---\n\n".join(formatted_chunks)
            except Exception as e:
                logger.error(f"Azure RAG Error: {e}")
                return ""

        if not self.vector_store:
            self.load_documents()

        if not self.vector_store:
            return ""

        try:
            # === 2в. Изменить метод query() — reranker ===
            # Получаем merged_results из hybrid search с k=20
            merged_results = self._hybrid_search(text, k=20)

            # Reranking если доступен (загружается лениво при первом вызове)
            self._ensure_reranker()
            if self._reranker and merged_results:
                from flashrank import RerankRequest
                passages = [{"id": str(i), "text": r.page_content} for i, r in enumerate(merged_results)]
                rerank_req = RerankRequest(query=text, passages=passages)
                reranked = self._reranker.rerank(rerank_req)
                # reranked возвращает list отсортированный по score, берём top-5
                top_ids = [int(r["id"]) for r in reranked[:5]]
                merged_results = [merged_results[i] for i in top_ids]
            else:
                merged_results = merged_results[:5]

            if not merged_results:
                return ""

            def _get_doc_label(doc):
                m = doc.metadata
                return (
                    m.get("name")
                    or m.get("question")   # для FAQ документов
                    or m.get("role")       # для contact документов
                    or doc.page_content[:30].replace("\n", " ")  # fallback: первые 30 символов текста
                    or "?"
                )
            logger.info(
                f"[RAG] Final docs: {[_get_doc_label(d) for d in merged_results[:3]]}"
            )
            formatted_chunks = [self._format_doc(doc) for doc in merged_results]
            logger.info(f"[RAG] Returning {len(formatted_chunks)} whole-record chunks")
            return "\n\n---\n\n".join(formatted_chunks)
        except Exception as e:
            logger.error(f"RAG Search Error: {e}")
            return ""
