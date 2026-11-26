from semantic_router import Route
from semantic_router.routers import SemanticRouter
from semantic_router.encoders import HuggingFaceEncoder
import logging

logger = logging.getLogger(__name__)

# Маршрут: чистый чат без RAG
# Примеры запросов которые НЕ требуют базы знаний
chitchat_route = Route(
    name="chitchat",
    utterances=[
        # Приветствия (RU)
        "привет", "здравствуй", "добрый день", "добрый вечер",
        "доброе утро", "хай", "хэй",
        # Приветствия (EN)
        "hello", "hi", "hey", "good morning", "good evening",
        # Приветствия (KZ)
        "сәлем", "салем", "қайырлы күн",
        # Вопросы о персонаже
        "как тебя зовут", "кто ты", "как тебя зовут",
        "расскажи о себе", "что ты умеешь", "что ты такое",
        "who are you", "what is your name", "tell me about yourself",
        # Smalltalk
        "как дела", "как ты", "как настроение", "ты в порядке",
        "how are you", "how are you doing", "are you okay",
        # Прощания
        "пока", "до свидания", "до встречи", "спасибо", "благодарю",
        "thank you", "thanks", "bye", "goodbye", "see you",
        "рахмет", "сау бол",
        # Простые фразы
        "ок", "окей", "понятно", "ясно", "хорошо",
        "okay", "ok", "got it", "understood", "sure",
    ],
)

# Маршрут: фактический запрос, нужна база знаний
factual_route = Route(
    name="factual",
    utterances=[
        # Вопросы о местах/кабинетах (медицина)
        "где находится", "как пройти", "какой кабинет",
        "расписание врача", "время работы", "часы приёма",
        "как записаться", "где регистратура", "телефон",
        "адрес", "как добраться",
        # Вопросы о персонале
        "какой врач", "кто лечит", "специалист по",
        "какие услуги", "что лечат", "какие анализы",
        # Вопросы о процедурах
        "как сделать", "как получить", "что нужно принести",
        "какие документы", "стоимость", "цена", "платно",
        # EN аналоги
        "where is", "how to get to", "what is the schedule",
        "appointment", "how to register", "which doctor",
        "what services", "how much does it cost",
    ],
)

class IntentRouter:
    """Semantic Router для принятия решения: нужен RAG или нет."""
    
    def __init__(self):
        self._router = None
        self._initialized = False
        
        # Загружаем ключевые слова один раз при инициализации
        from config.loader import get_rag_keywords, get_chitchat_exact
        self.rag_keywords = get_rag_keywords()
        self.chitchat_exact = get_chitchat_exact()
    
    def initialize(self):
        """Ленивая инициализация — только при первом вызове."""
        if self._initialized:
            return
        self._initialized = True # Set early to prevent double init
        try:
            logger.info("[IntentRouter] Initializing HuggingFace encoder...")
            # all-MiniLM-L6-v2 — лёгкий, быстрый, многоязычный
            encoder = HuggingFaceEncoder(
                name="sentence-transformers/all-MiniLM-L6-v2"
            )
            self._router = SemanticRouter(
                encoder=encoder,
                routes=[chitchat_route, factual_route]
            )
            self._initialized = True
            logger.info("[IntentRouter] Ready.")
        except Exception as e:
            logger.error(f"[IntentRouter] Init failed: {e}")
            self._router = None
    
    def needs_rag(self, query: str) -> bool:
        q = query.strip().lower()

        # 1. Exact chitchat match (точное совпадение или очень короткий запрос)
        if q in self.chitchat_exact or len(q) < 4:
            logger.info(f"[IntentRouter] Exact chitchat: '{query}' -> False")
            return False

        # 2. Явные chitchat-фразы (содержит, но не начинается — избегаем false positive)
        CHITCHAT_PHRASES = ["как дела", "как тебя зовут", "кто ты", "что ты умеешь"]
        if any(phrase in q for phrase in CHITCHAT_PHRASES):
            # Но только если нет RAG-ключевых слов в том же запросе
            if not any(kw in q for kw in self.rag_keywords):
                logger.info(f"[IntentRouter] Chitchat phrase: '{query}' -> False")
                return False

        # 3. Lexicon triggers — домен гарантированно требует RAG
        if any(kw in q for kw in self.rag_keywords):
            logger.info(f"[IntentRouter] Lexicon trigger: '{query}' -> True")
            return True

        # 4. Semantic router (ML)
        if self._router is not None and self._initialized:
            try:
                # Проверка что индекс semantic router действительно готов
                router_idx = getattr(self._router, 'index', None)
                if router_idx is None or getattr(router_idx, 'index', None) is None:
                    logger.debug("[IntentRouter] Semantic router index not ready, skipping ML step")
                    return False  # консервативный дефолт
                route = self._router(query)
                result = route.name != "chitchat" if (route and route.name) else True
                logger.info(f"[IntentRouter] ML Route: '{query[:30]}' → {route.name if route else 'None'}, needs_rag={result}")
                return result
            except Exception as e:
                logger.error(f"[IntentRouter] ML Routing error: {e}")

        # 5. Default: если ML не сработал — False (не засорять RAG мусором)
        logger.info(f"[IntentRouter] Default fallback: '{query}' -> False")
        return False

# Синглтон — инициализируется один раз при импорте
intent_router = IntentRouter()
