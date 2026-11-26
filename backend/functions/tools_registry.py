"""
Реестр function calling инструментов для AVARA.
Универсальный — инструменты не привязаны к домену.
Для добавления нового инструмента: добавь его в AVARA_FUNCTION_TOOLS
и реализуй обработчик в function_executor.py.
"""

AVARA_FUNCTION_TOOLS = [
    {
        "type": "function",
        "name": "check_available_slots",
        "strict": True,
        "description": (
            "Checks available appointment slots. "
            "ONLY call this when the user EXPLICITLY asks to BOOK an appointment "
            "or asks about FREE TIME SLOTS. "
            "Do NOT call for general questions like 'where is the doctor' or "
            "'who are the therapists' — those are answered from the knowledge base. "
            "Trigger phrases: 'запишите меня', 'хочу записаться', 'свободное время', "
            "'есть ли места', 'book appointment', 'schedule a visit'."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "service_type": {
                    "type": "string",
                    "description": "Type of service or specialist (e.g. therapist, room, table)"
                },
                "date": {
                    "type": ["string", "null"],
                    "description": "Requested date in YYYY-MM-DD format, or null for nearest available"
                }
            },
            "required": ["service_type", "date"],
            "additionalProperties": False
        }
    },
    {
        "type": "function",
        "name": "book_appointment",
        "strict": True,
        "description": (
            "Books an appointment. ONLY call when user explicitly confirmed "
            "they want to book a specific time slot after seeing available options. "
            "Never call for informational questions about doctors or locations."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "service_type": {"type": "string"},
                "date": {"type": "string"},
                "time": {"type": "string"},
                "person_name": {
                    "type": ["string", "null"],
                    "description": "Name of the specialist or resource to book"
                }
            },
            "required": ["service_type", "date", "time", "person_name"],
            "additionalProperties": False
        }
    }
]
