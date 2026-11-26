"""
app_logic.py — Clean Web Backend AppLogic
==========================================
Supports both Ollama (local) and OpenAI (API) LLM streaming.
Integrates RAG context from backend/data/ folder.
Detects query language for multi-lingual responses.
"""
import asyncio
import logging
import os
import re
import json
import time
from datetime import datetime
from typing import Optional, List, Dict, AsyncGenerator
from ollama import AsyncClient as OllamaAsyncClient # type: ignore
from openai import AsyncOpenAI, AsyncAzureOpenAI # type: ignore
from rag_manager import RagManager # type: ignore
from intent_router import intent_router

logger = logging.getLogger(__name__)

OLLAMA_KEEP_ALIVE = "3m"  # Keep model in VRAM for 3 mins after last request
ENABLE_CLOUD_REWRITE = True  # internal flag for cloud query rewrite
USE_RESPONSES_API_FOR_OPENAI_RAG = True
ENABLE_WEB_SEARCH = False  # web search по умолчанию выключен



def detect_query_language(text: str) -> str:
    """Detects the language of the query and returns an instruction string."""
    t = text.lower()
    if any(c in t for c in "әіңғүұқөһ"):
        return "RESPOND IN KAZAKH ONLY."
    if re.search(r"[а-яё]", t):
        return "RESPOND IN RUSSIAN ONLY."
    if re.search(r"[a-z]", t):
        return "RESPOND IN ENGLISH ONLY."
    return "RESPOND IN THE SAME LANGUAGE AS THE USER."


def detect_text_language(text: str) -> str:
    """Simple heuristic to detect the language of text (ru, kk, en)."""
    t = text.lower()
    if any(c in t for c in "әіңғүұқөһ"):
        return "kk"
    if re.search(r"[а-яё]", t):
        return "ru"
    return "en"


class AppLogic:
    def __init__(self, ollama_url="http://localhost:11434"):
        self.ollama = OllamaAsyncClient(host=ollama_url)
        # Initialize OpenAI if API key is present
        self.openai_client = None
        self._openai_api_key = os.getenv("OPENAI_API_KEY", "")
        if self._openai_api_key:
            self.openai_client = AsyncOpenAI(api_key=self._openai_api_key)

        # Initialize Azure OpenAI
        self.azure_openai_client = None
        self._azure_openai_api_key = ""
        self._azure_openai_endpoint = ""

        # Initialize RAG Logic
        self.rag = RagManager()

        # Store basic chat history
        self.chat_history: List[Dict[str, str]] = []
        # OpenAI Vector Store ID для file_search
        self.openai_vector_store_id = os.getenv("OPENAI_VECTOR_STORE_ID", "").strip() or None
        
        # Fallback: читать из config.json если env не задан
        if not self.openai_vector_store_id:
            try:
                import json
                config_path = os.path.join(os.path.dirname(__file__), "config.json")
                if os.path.exists(config_path):
                    with open(config_path, "r", encoding="utf-8") as f:
                        cfg = json.load(f)
                    saved_id = cfg.get("openaiVectorStoreId", "").strip()
                    if saved_id:
                        self.openai_vector_store_id = saved_id
                        logger.info(f"[AppLogic] Vector Store ID loaded from config: {saved_id}")
            except Exception as e:
                logger.warning(f"[AppLogic] Could not read vector store ID from config: {e}")

    def set_openai_key(self, key: str):
        """Dynamically set the OpenAI API key (e.g. from the web UI)."""
        self._openai_api_key = key
        if key:
            self.openai_client = AsyncOpenAI(api_key=key)
            # Подтянуть vector_store_id из env или config если не установлен
            if not self.openai_vector_store_id:
                self.openai_vector_store_id = os.getenv("OPENAI_VECTOR_STORE_ID", "").strip() or None
                if not self.openai_vector_store_id:
                    try:
                        import json
                        config_path = os.path.join(os.path.dirname(__file__), "config.json")
                        if os.path.exists(config_path):
                            with open(config_path, "r", encoding="utf-8") as f:
                                cfg = json.load(f)
                            saved_id = cfg.get("openaiVectorStoreId", "").strip()
                            if saved_id:
                                self.openai_vector_store_id = saved_id
                    except Exception as e:
                        logger.warning(f"[AppLogic] set_openai_key could not read config: {e}")
            if self.openai_vector_store_id:
                logger.info(f"[AppLogic] OpenAI Vector Store ID loaded: {self.openai_vector_store_id}")
            logger.info("OpenAI API key updated successfully.")
        else:
            self.openai_client = None

    def set_azure_openai_credentials(self, endpoint: str, key: str):
        """Dynamically set the Azure OpenAI credentials."""
        self._azure_openai_endpoint = endpoint
        self._azure_openai_api_key = key
        if endpoint and key:
            self.azure_openai_client = AsyncAzureOpenAI(
                azure_endpoint=endpoint,
                api_key=key,
                api_version="2024-02-15-preview"
            )
            logger.info("Azure OpenAI credentials updated successfully.")
        else:
            self.azure_openai_client = None

    async def _translate_for_rag(self, text: str, model: str, target_lang: str = "ru") -> str:
        """
        Быстро переводит поисковый запрос для кросс-языкового RAG поиска.
        Использует уже подключённый LLM — никаких внешних API.
        """
        # Если запрос уже на нужном языке — не переводить
        detected_lang = detect_text_language(text)
        if detected_lang == target_lang:
            return text
        
        # Перевести через LLM одним коротким промптом
        try:
            if self.azure_openai_client:
                resp = await self.azure_openai_client.chat.completions.create(
                    model=model,
                    messages=[{
                        "role": "user",
                        "content": (
                            f"Translate to {target_lang}, "
                            f"return ONLY the translation, no explanation:\n{text}"
                        )
                    }],
                    max_tokens=100,
                    temperature=0
                )
                return resp.choices[0].message.content.strip()
        except Exception as e:
            logger.warning(f"[RAG] Translation failed: {e}, using original")
        
        return text  # fallback — оригинальный запрос

    async def _rewrite_query_if_needed(self, query: str, history: list, model: str) -> str:
        """
        Resolve simple anaphora in follow‑up questions using recent assistant messages.
        Only runs when ENABLE_CLOUD_REWRITE is True.
        """
        if not ENABLE_CLOUD_REWRITE:
            return query

        # Rule‑based detection: treat very short queries or known pointer tokens as pure anaphora
        ANAPHORA_TOKENS = {"там", "они", "он", "она", "кто там", "их", "это",
                           "а там", "а они", "тоже", "и они"}
        # Расширенный список follow-up паттернов
        FOLLOWUP_PATTERNS = {
            "а какие", "а когда", "а где", "а кто", "и когда",
            "и где", "их часы", "часы приема", "время приема",
            "а расписание", "расписание у них",
        }
        q_lower = query.strip().lower()
        is_followup = (
            q_lower in ANAPHORA_TOKENS
            or len(query.split()) <= 2
            or any(q_lower.startswith(p) for p in FOLLOWUP_PATTERNS)
        )

        if is_followup and history:
            from config.loader import get_rag_keywords
            domain_keywords = get_rag_keywords()
            has_own_keywords = any(kw in q_lower for kw in domain_keywords)

            if has_own_keywords:
                logger.info(f"[REWRITE] Skipped — query has own domain keywords: '{query}'")
                return query  # НЕ клеить, запрос самодостаточен

            # Берём последний USER запрос (не текущий) — он содержит тему
            last_user_topic = next(
                (m["content"] for m in reversed(history)
                 if m.get("role") == "user" and m["content"] != query),
                None,
            )
            if last_user_topic:
                rewritten = f"{last_user_topic} {query}"
                logger.info(f"[REWRITE] Follow‑up: '{query}' → '{rewritten}'")
                return rewritten
        # No rewrite needed
        return query

    async def _ask_via_responses_api(
        self,
        query: str,
        system_instructions: str,
        history: list,
        model: str = "gpt-4o",
        vector_store_id: str | None = None,
        rag_provider: str = "none",
        enable_web_search: bool = False,
        image_b64: str = None
    ) -> str:
        """
        Calls OpenAI Responses API with function calling and optional file_search.
        Used when ragProvider = 'openai' and model is gpt-*.
        Returns plain text string (same interface as chat.completions path).
        """
        from functions.tools_registry import AVARA_FUNCTION_TOOLS
        from functions.function_executor import execute_function

        # Build tool list
        tools = []

        # file_search только если явно выбран ragProvider=openai И есть vector store
        if rag_provider == "openai" and vector_store_id:
            tools.append({
                "type": "file_search",
                "vector_store_ids": [vector_store_id],
                "max_num_results": 8
            })

        # Web search — управляется переключателем из UI (enableWebSearch)
        if enable_web_search:
            tools.append({
                "type": "web_search",
                "search_context_size": "medium"
            })

        # Custom function tools (domain-agnostic)
        tools.extend(AVARA_FUNCTION_TOOLS)

        logger.info(
            f"[ResponsesAPI] Tools configured: "
            f"{[t.get('type','function')+'='+t.get('name','') if t.get('type')=='function' else t.get('type','?') for t in tools]}, "
            f"vector_store={'yes' if vector_store_id else 'no'}"
        )

        # --- Dual-inject system instructions for maximum compliance ---
        # The Responses API `instructions` param is less strictly followed than a Chat
        # Completions system message. By ALSO prepending a system-role message in
        # input_items we mirror the Chat Completions behaviour and get much better
        # adherence to style/length rules (especially with web_search active).
        enforcement_tail = (
            "\n\n[⚠ ОБЯЗАТЕЛЬНО]: Независимо от объёма найденной информации, "
            "твой ответ ОБЯЗАН строго соответствовать правилам формата, стиля "
            "и длины, указанным выше. Не превышай заданный объём. Не используй "
            "списки и таблицы, если это запрещено правилами. СЛЕДУЙ ПРАВИЛАМ ДОСЛОВНО."
        )
        enforced_instructions = system_instructions + enforcement_tail

        # Convert history to Responses API input format
        input_items = []
        # Prepend system instructions as a proper system-role message (mirrors Chat Completions)
        input_items.append({"role": "system", "content": enforced_instructions})
        for msg in history:
            role = msg.get("role")
            content = msg.get("content", "")
            if role in ("user", "assistant"):
                # content может быть строкой (текст) или списком (multimodal)
                input_items.append({"role": role, "content": content})

        # Add current query (with optional image for multimodal)
        if image_b64:
            logger.info("[Vision] Injecting image into Responses API user turn.")
            input_items.append({
                "role": "user",
                "content": [
                    {"type": "input_text", "text": query or "Что на этом изображении?"},
                    {
                        "type": "input_image",
                        "image_url": f"data:image/jpeg;base64,{image_b64}"
                    }
                ]
            })
        else:
            input_items.append({"role": "user", "content": query})

        # --- First API call ---
        response = await self.openai_client.responses.create(
            model=model,
            instructions=enforced_instructions,
            input=input_items,
            tools=tools if tools else None,
            parallel_tool_calls=False,  # safer for AVARA's sequential flow
            store=False  # stateless — we manage history ourselves
        )

        # --- Handle function calls (multi-turn tool loop) ---
        MAX_TOOL_TURNS = 3  # prevent infinite loops
        turn = 0
        
        # Diagnostic logging for actual tool types invoked
        called_tools = [item.type for item in response.output if hasattr(item, 'type')]
        logger.info(f"[ResponsesAPI] Model called these tool steps: {called_tools}")

        while turn < MAX_TOOL_TURNS:
            # Collect all function_call items from output
            fn_calls = [
                item for item in response.output
                if item.type == "function_call"
            ]

            if not fn_calls:
                break  # no more tool calls, done

            # Execute all function calls
            tool_outputs = []
            for fn in fn_calls:
                logger.info(f"[ResponsesAPI] Calling function: {fn.name}({fn.arguments})")
                result = await execute_function(fn.name, fn.arguments)
                tool_outputs.append({
                    "type": "function_call_output",
                    "call_id": fn.call_id,
                    "output": result
                })

            # Second API call: send function results back
            # IMPORTANT: pass full previous output + new tool results as input
            follow_up_input = list(response.output) + tool_outputs
            response = await self.openai_client.responses.create(
                model=model,
                instructions=enforced_instructions,
                input=follow_up_input,
                tools=tools if tools else None,
                parallel_tool_calls=False,
                store=False
            )
            turn += 1

        # --- Extract final text + inline citations from response output items ---
        # OpenAI Responses API puts file_search citations as 'annotations' on message items.
        # We extract them and append 【doc:filename】 badges inline in the text.
        raw_text = response.output_text or ""

        # Try to build richer text with annotations from output items
        try:
            enriched_parts = []
            for item in response.output:
                # message items have role="assistant" and content list
                if not hasattr(item, 'role') or item.role != 'assistant':
                    continue
                contents = getattr(item, 'content', []) or []
                for content_block in contents:
                    block_text = getattr(content_block, 'text', '') or ''
                    annotations = getattr(content_block, 'annotations', []) or []
                    if not block_text:
                        continue

                    if annotations:
                        # Build mapping: citation index mark → filename
                        rebuilt = block_text
                        seen_files = []
                        for ann in annotations:
                            ann_type = getattr(ann, 'type', '')
                            if ann_type == 'file_citation':
                                file_id = getattr(ann, 'file_id', '')
                                filename = getattr(ann, 'filename', '') or file_id or 'База знаний'
                                ann_token = getattr(ann, 'text', '')  # e.g. 【4:0†filename】
                                basename = filename.split('/')[-1].split('\\')[-1]
                                display = re.sub(r'^(?:doc:\s*)+', '', basename, flags=re.IGNORECASE)
                                display = re.sub(r'\.(docx?|pdf|txt|md)$', '', display, flags=re.IGNORECASE).strip()
                                badge = f'\u3010doc:{display}\u3011'
                                if ann_token:
                                    rebuilt = rebuilt.replace(ann_token, badge)
                                elif display not in seen_files:
                                    seen_files.append(display)
                        # Append any files not already inlined
                        for f in seen_files:
                            if f'\u3010doc:{f}\u3011' not in rebuilt:
                                rebuilt = rebuilt.rstrip() + f' \u3010doc:{f}\u3011'
                        enriched_parts.append(rebuilt)
                    else:
                        enriched_parts.append(block_text)

            if enriched_parts:
                raw_text = ' '.join(enriched_parts)
        except Exception as e:
            logger.warning(f"[ResponsesAPI] Could not extract annotations: {e}. Using output_text fallback.")
            raw_text = response.output_text or ""

        # Normalize any remaining 【4:0†filename】 tokens (and strip any duplicate doc: prefix)
        def _normalize_citation(m):
            name = m.group(1).strip()
            name = re.sub(r'^(?:doc:\s*)+', '', name, flags=re.IGNORECASE)
            if '\u2020' in name:  # dagger †
                name = name.split('\u2020', 1)[1].strip()
            name = re.sub(r'^\d+:\d+\s*', '', name)
            if not name or name.lower() == 'source':
                name = '\u0411\u0430\u0437\u0430 \u0437\u043d\u0430\u043d\u0438\u0439'  # База знаний
            display = re.sub(r'^(?:doc:\s*)+', '', name, flags=re.IGNORECASE)
            display = re.sub(r'\.(docx?|pdf|txt|md)$', '', display, flags=re.IGNORECASE).strip()
            return f'\u3010doc:{display}\u3011'

        clean_text = re.sub(r'\u3010([^\u3011]+)\u3011', _normalize_citation, raw_text).strip()
        logger.info(f"[ResponsesAPI] Final response length={len(clean_text)}, has_citations={'doc:' in clean_text}")
        return clean_text

    async def ask_query(
        self,
        user_text: str,
        model: str = "gemma4:e2b",
        system_prompt: str = "You are Nika, a helpful AI avatar. STRICT RULES: 1. Respond ONLY in the same language as the user. 2. NO EMOJIS (like 😊). 3. Use ONLY *Happy* or *Sad* tags at the start. 4. Summarize information clearly. 5. No tables.",
        rag_provider: str = "openai",
        image_b64: str = None,
        enable_web_search: bool = False
    ):
        """
        Streams a response from either local Ollama or OpenAI based on the model name.
        Automatically detects query language and injects RAG context.
        """
        # Сохранить в историю — если есть картинка, сохранить multimodal контент
        if image_b64:
            self.chat_history.append({
                "role": "user",
                "content": [
                    {"type": "input_text", "text": user_text},
                    {"type": "input_image", "image_url": f"data:image/jpeg;base64,{image_b64}"}
                ]
            })
        else:
            self.chat_history.append({"role": "user", "content": user_text})

        # Detect language
        lang_instr = detect_query_language(user_text)
        logger.info(f"Detected language instruction: {lang_instr}")

        # RAG Injection
        context = ""
        if self.rag and rag_provider != "none":
            is_local_model = not (model.startswith("gpt-"))
            
            if is_local_model and not intent_router.needs_rag(user_text):
                logger.info("[RAG] Skipped by IntentRouter (chitchat/identity)")
            else:
                rag_query = user_text

                # Rewrite только для local RAG
                if rag_provider == "local":
                    rag_query = await self._rewrite_query_if_needed(rag_query, self.chat_history, model)
                else:
                    logger.info(f"[REWRITE] Skipped for rag_provider={rag_provider} — model has full history")
                
                print(f"[RAG DEBUG] provider={rag_provider}", flush=True)
                if rag_provider == "openai":
                    # file_search делается внутри Responses API — local query не нужен
                    context = ""
                    logger.info("[RAG] Skipped local query — using OpenAI file_search")
                else:
                    context = await asyncio.to_thread(
                        self.rag.query,
                        rag_query, 
                        k=3,
                        provider=rag_provider
                    )
                print(f"[RAG DEBUG] context length={len(context) if context else 0}", flush=True)
            
        # 1. Build the base full_system (Identity + Rules) WITHOUT RAG context
        current_dt = datetime.now().strftime("%Y-%m-%d %H:%M")
        
        full_system = (
            f"{system_prompt}\n\n"
            f"[СИСТЕМНЫЕ СЛУЖЕБНЫЕ ПРАВИЛА]:\n"
            f"1. ТЕКУЩЕЕ ВРЕМЯ И ДАТА: {current_dt}.\n"
            f"2. ПРИОРИТЕТ ФОРМАТА И ОБЪЕМА: Все правила стиля, длины ответа и формата (например, запрет списков/таблиц или ограничение на 2-3 предложения), указанные выше в твоей роли, являются АБСОЛЮТНЫМ ПРИОРИТЕТОМ! Соблюдай их неукоснительно.\n"
            f"3. БАЗА ЗНАНИЙ И ИНТЕРНЕТ: Для корпоративных документов используй file_search. Если пользователь спрашивает о любых внешних фактах, свежих новостях, событиях, персоналиях, терминах или технологиях, о которых у тебя нет точных или актуальных сведений — ОБЯЗАТЕЛЬНО используй инструмент web_search, чтобы найти достоверный ответ, а не гадать. Если данные взяты из web_search, оформи ссылки в формате [Заголовок](URL). Для локальных документов базы знаний ссылки вручную не пиши (они добавляются автоматически).\n"
            f"4. ТРАНСЛИТЕРАЦИЯ: Если ты отвечаешь на АНГЛИЙСКОМ, но данные из справочника на РУССКОМ, обязательно транслитерируй имена и названия на латиницу.\n"
        )
        # Add language instructions
        full_system += f"\n{lang_instr}"

        # 2. Build the standard augmented_prompt (System + Rules + Lang + Context) for non-Gemma models
        augmented_prompt = full_system
        if context:
            augmented_prompt += f"\n\n[ЗНАНИЯ ИЗ СПРАВОЧНИКА]:\n{context}\n\n"
        # Prepare messages
        if "gemma4" in model.lower():
            # Gemma4 Production Configuration:
            # - Identity: Hardened prefix to suppress model defaults
            # - Thinking: Disabled via API (no reasoning blocks in stream)
            identity_prefix = (
                "Ты — AI-аватар по имени Ника. "
                "Ты НЕ Gemma и НЕ языковая модель от Google DeepMind. "
                "Никогда не называй себя Gemma. Всегда отвечай от имени Ники. "
            )
            persona_system = identity_prefix + full_system
            
            gemma_messages = [{"role": "system", "content": persona_system}]
            
            for msg in self.chat_history[-6:-1]:
                if msg.get("role") != "system":
                    gemma_messages.append(msg)
            
            user_content = user_text
            if context:
                # Optimized RAG structure for local models
                user_content = (
                    "НИЖЕ ПРИВЕДЕНЫ ДАННЫЕ ИЗ СПРАВОЧНИКА (В ФОРМАТЕ ЗАПИСЕЙ).\n"
                    "ВНИМАТЕЛЬНО НАЙДИ НУЖНУЮ ИНФОРМАЦИЮ В ДАННЫХ НИЖЕ.\n\n"
                    f"ДАННЫЕ:\n{context}\n\n"
                    f"ВОПРОС: {user_text}\n"
                    "ОТВЕТ НИКИ:"
                )
            gemma_messages.append({"role": "user", "content": user_content})
            messages = gemma_messages
            
            # DEBUG: Print the final message structure to terminal
            print(f"[LLM DEBUG] FINAL MESSAGES SENT TO {model}:\n{json.dumps(messages, ensure_ascii=False, indent=2)}", flush=True)
        else:
            # Standard pattern for GPT/Azure
            messages = [{"role": "system", "content": augmented_prompt}] + self.chat_history[-6:]
            
            # -------------------------------------------------------------
            # VISION SUPPORT (Multimodal Message Injection)
            # -------------------------------------------------------------
            VISION_MODELS = {"azure-openai", "openai"} # gemma uses ollama, which we don't support multimodal yet
            # Also gpt-* from openai supports vision (gpt-4o, gpt-4-turbo)
            is_vision_model = (model == "azure-openai" or model.startswith("gpt-"))
            supports_vision = is_vision_model and image_b64

            if supports_vision:
                logger.info("[Vision] Injecting multimodal image into the last user message.")
                # The last message in chat_history is the current user_text.
                # Let's replace its simple text content with a multimodal array
                vision_message = {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": user_text or "Что на этом изображении?"
                        },
                        {
                            "type": "image_url",
                            "image_url": {
                                "url": f"data:image/jpeg;base64,{image_b64}",
                                "detail": "auto"
                            }
                        }
                    ]
                }
                # Replace the last element in messages (which is the user message we just appended)
                messages[-1] = vision_message

            if not supports_vision and image_b64:
                logger.warning(f"[Vision] Model {model} doesn't support vision, ignoring attached image.")
            # -------------------------------------------------------------

            
            # DEBUG for other models as well
            print(f"[LLM DEBUG] FINAL MESSAGES SENT TO {model}:\n{json.dumps(messages, ensure_ascii=False, indent=2)}", flush=True)
        
        logger.info(f"LLM Query: model={model}, messages={len(messages)}")
        # Use a more explicit check and logging to satisfy strict type checkers
        logger.debug(f"System Prompt prepared. Length: {len(augmented_prompt)}")

        # Роутинг: Responses API только для gpt-* + ragProvider=openai
        vector_store_id = getattr(self, 'openai_vector_store_id', '') or \
                          os.getenv("OPENAI_VECTOR_STORE_ID", "")

        logger.info(
            f"[DEBUG] use_responses_path check: "
            f"model={model}, rag_provider={rag_provider}, "
            f"openai_client={'yes' if self.openai_client else 'no'}, "
            f"USE_RESPONSES_API={USE_RESPONSES_API_FOR_OPENAI_RAG}, "
            f"vector_store_id={getattr(self, 'openai_vector_store_id', 'NOT SET')}"
        )

        # Responses API используется для gpt-* если:
        # - есть OpenAI клиент
        # - включён хотя бы один tool (file_search, web_search, или custom functions)
        use_responses_path = (
            model.startswith("gpt-")
            and self.openai_client is not None
            and USE_RESPONSES_API_FOR_OPENAI_RAG
        )

        if use_responses_path:
            # Rewrite только для local — Responses API сам видит всю историю диалога
            if rag_provider == "local":
                rag_query = await self._rewrite_query_if_needed(user_text, self.chat_history, model)
            else:
                rag_query = user_text
                logger.info(f"[REWRITE] Skipped entirely for rag_provider={rag_provider} — model has full history")

            # Для local RAG — добавить контекст в system instructions
            responses_system = full_system
            if context and rag_provider == "local":
                # Только для local добавляем контекст в промпт
                responses_system += f"\n\n[ЗНАНИЯ ИЗ СПРАВОЧНИКА]:\n{context}\n\n"
            # Для rag_provider="openai" — контекст не нужен,
            # file_search tool сам достанет релевантные данные из vector store

            response_text = await self._ask_via_responses_api(
                query=rag_query,
                system_instructions=responses_system,
                history=self.chat_history[:-1],
                model=model,
                vector_store_id=vector_store_id or None,
                rag_provider=rag_provider,
                enable_web_search=enable_web_search,
                image_b64=image_b64
            )
            # Сохранить ответ ассистента в историю ДО yield
            self.chat_history.append({"role": "assistant", "content": response_text})
            logger.info(f"[ResponsesAPI] Saved assistant response to history, length={len(response_text)}")
            # Стриминг через WebSocket: разбиваем ответ на предложения.
            # Сначала маскируем URLs и цитаты, чтобы точки внутри них не резали предложения.
            def _split_sentences_url_safe(text: str):
                masked = text
                placeholders = {}
                idx = 0
                patterns = (
                    r'\u3010[^\u3011]*\u3011',
                    r'!?\[[^\]]*\]\([^)]*\)',
                    r'https?://\S+',
                    r'www\.\S+',
                    r'\b\d+\.\d+\b',          # Decimal numbers (e.g. 2.0, 3.14)
                    r'(?:^|\s)\d+\.(?=\s|$)',  # List numbers (e.g. 1. , 2. )
                )
                for pattern in patterns:
                    for m in list(re.finditer(pattern, masked)):
                        key = f'\x00P{idx}\x00'
                        placeholders[key] = m.group(0)
                        masked = masked.replace(m.group(0), key, 1)
                        idx += 1
                parts = re.split(r'([.!?\n]+)', masked)
                segments = []
                for j in range(0, len(parts), 2):
                    chunk = parts[j]
                    punct = parts[j+1] if j+1 < len(parts) else ""
                    seg = chunk + punct
                    if seg.strip():
                        for key, val in placeholders.items():
                            seg = seg.replace(key, val)
                        segments.append(seg)
                return segments

            for segment in _split_sentences_url_safe(response_text):
                if segment:
                    yield segment
                    await asyncio.sleep(0.015)
            return

        try:
            collected_tokens: List[str] = []

            if model == "azure-openai":
                if not self.azure_openai_client:
                    yield "Azure OpenAI credentials are missing. Please set them in Settings. *Sad*"
                    return
                # Azure OpenAI Streaming (Using 'gpt-4o' as the default deployment name)
                generator = await self.azure_openai_client.chat.completions.create(
                    model="gpt-4o",
                    messages=messages,
                    stream=True,
                )
                async for chunk in generator:
                    if chunk.choices and chunk.choices[0].delta.content is not None:
                        token = str(chunk.choices[0].delta.content)
                        collected_tokens.append(token)
                        yield token
                full_response = "".join(collected_tokens)
            elif model.startswith("gpt-"):
                if not self.openai_client:
                    yield "OpenAI API key is missing. Please set it in Settings. *Sad*"
                    return
                # OpenAI Streaming
                generator = await self.openai_client.chat.completions.create(
                    model=model,
                    messages=messages,
                    stream=True,
                )
                async for chunk in generator:
                    if chunk.choices and chunk.choices[0].delta.content is not None:
                        token = str(chunk.choices[0].delta.content)
                        collected_tokens.append(token)
                        yield token
                full_response = "".join(collected_tokens)
            else:
                # Ollama / Local
                think_mode = False if "gemma4" in model.lower() else None
                
                chat_kwargs = {
                    "model": model,
                    "messages": messages,
                    "stream": True,
                    "keep_alive": OLLAMA_KEEP_ALIVE,
                }
                if think_mode is not None:
                    chat_kwargs["think"] = think_mode
                
                generator = await self.ollama.chat(**chat_kwargs)

                # Use different streaming filter for Gemma4 vs others
                if "gemma4" in model.lower():
                    async for token in self._stream_gemma4(generator):
                        collected_tokens.append(token)
                        yield token
                else:
                    # Standard streaming for other models
                    async for chunk in generator:
                        if "message" in chunk and "content" in chunk["message"]:
                            token = str(chunk["message"]["content"])
                            collected_tokens.append(token)
                            yield token
                
                full_response = "".join(collected_tokens)

            self.chat_history.append({"role": "assistant", "content": full_response})
            logger.info(f"Finished streaming response from {model}.")

        except Exception as e:
            err_msg: str = str(e)
            logger.error(f"Error during LLM streaming ({model}): {err_msg}")
            snippet: str = err_msg[0:100] if len(err_msg) > 100 else err_msg
            yield f"I'm sorry, I encountered an error: {snippet}. *Sad*"

    async def _stream_gemma4(self, generator):
        """Stream Gemma4 — thinking disabled via API, simple passthrough."""
        async for chunk in generator:
            if "message" in chunk and "content" in chunk["message"]:
                token = str(chunk["message"]["content"])
                if token:
                    yield token

    def _strip_thoughts(self, text: str) -> str:
        """Strip model-generated thoughts before saving to history."""
        import re
        # Remove <|channel>thought....<channel|> pattern
        text = re.sub(r'<\|channel>thought.*?<channel\|>', '', text, flags=re.DOTALL)
        
        # Remove Thinking Process blocks
        for end_marker in ["...done thinking.", "</think>"]:
            if end_marker in text:
                text = text.split(end_marker, 1)[1]
                break
        
        # Remove starting markers if they still exist
        for start in ["Thinking...\n", "Thinking Process:\n", "<|think|>"]:
            text = text.replace(start, "")
            
        return text.strip()

    async def generate_proactive_response(self, last_user_text: str = "", history: Optional[List[Dict[str, str]]] = None):
        """
        Generates a proactive response based on RAG context and conversation history.
        """
        # Detect language from last user text or history
        lang = "en"
        h_list: List[Dict[str, str]] = list(history) if history is not None else list(self.chat_history)
        
        if last_user_text:
            lang = detect_text_language(last_user_text)
        elif h_list:
            # Check last few messages
            for msg in reversed(h_list):
                content = msg.get("content") or ""
                if content:
                    lang = detect_text_language(content)
                    if lang != "en":
                        break
            
        lang_instructions = {
            "en": "Respond in English.",
            "ru": "Отвечай на русском языке.",
            "kk": "Қазақ тілінде жауап бер."
        }
        target_lang_instr = lang_instructions.get(lang, "Respond in English.")

        # Query RAG for something relevant
        context = self.rag.query(f"Topic related to {last_user_text or 'engaging the user'}")
        
        prompt = (
            "You are Nika, a helpful AI avatar. The user has been silent for a while. "
            "Based on the conversation history and context, ask a very brief follow-up question "
            "or share a short interesting fact to re-engage them. One short sentence maximum. "
            "Occasionally use an emotion tag like *Happy*. "
            f"{target_lang_instr}\n\n"
        )
        if context:
            prompt += f"Context: {context}\n\n"
        
        # Use recent history (max 4)
        recent_msgs = h_list[-4:] if len(h_list) > 4 else h_list # type: ignore
        
        messages = [{"role": "system", "content": prompt}] + recent_msgs
        
        try:
            model = "gpt-4o-mini" if self.openai_client else "gemma4:e2b"
            
            response_text = ""
            if model.startswith("gpt-"):
                res = await self.openai_client.chat.completions.create(
                    model=model,
                    messages=messages,
                    stream=False,
                    max_tokens=60
                )
                response_text = res.choices[0].message.content or "" # type: ignore
            else:
                res = await self.ollama.chat(
                    model=model,
                    messages=messages,
                    stream=False,
                    keep_alive=OLLAMA_KEEP_ALIVE
                )
                response_text = res['message']['content'] # type: ignore
                
            return response_text.strip()
        except Exception as e:
            logger.error(f"Error generating proactive response: {e}")
            fallback = {
                "en": "Is there anything else you'd like to talk about? *Happy*",
                "ru": "О чем еще ты хочешь поговорить? *Happy*",
                "kk": "Тағы не туралы сөйлескіңіз келеді? *Happy*"
            }
            return fallback.get(lang, fallback["en"])
