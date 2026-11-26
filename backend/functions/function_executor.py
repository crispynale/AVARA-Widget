import json
import logging

logger = logging.getLogger(__name__)

async def execute_function(name: str, arguments: str) -> str:
    """
    Executes a function call by name. Returns string result.
    Add new function handlers here as elif branches.
    """
    try:
        args = json.loads(arguments)
    except json.JSONDecodeError:
        return json.dumps({"error": f"Invalid arguments JSON for {name}"})

    if name == "check_available_slots":
        return await _check_slots_stub(args)
    elif name == "book_appointment":
        return await _book_appointment_stub(args)
    elif name == "generate_qr_code":
        return json.dumps({
            "status": "ok",
            "qr_token": "qr://generated-token",
            "content": args.get("content", ""),
            "label": args.get("label", "QR Code")
        })
    else:
        logger.warning(f"[FunctionExecutor] Unknown function called: {name}")
        return json.dumps({"error": f"Unknown function: {name}"})


async def _check_slots_stub(args: dict) -> str:
    """Stub — replace with Google Sheets API in next sprint."""
    service = args.get("service_type", "service")
    date = args.get("date") or "nearest available date"
    return json.dumps({
        "status": "ok",
        "service": service,
        "date": date,
        "available_slots": ["09:00", "11:30", "14:00", "16:30"],
        "note": "Stub data — connect Google Sheets in next sprint"
    })


async def _book_appointment_stub(args: dict) -> str:
    """Stub — replace with Google Sheets API in next sprint."""
    return json.dumps({
        "status": "ok",
        "booked": True,
        "service": args.get("service_type"),
        "date": args.get("date"),
        "time": args.get("time"),
        "person": args.get("person_name"),
        "confirmation": "Appointment confirmed. Details sent to registry.",
        "note": "Stub — connect Google Sheets in next sprint"
    })
