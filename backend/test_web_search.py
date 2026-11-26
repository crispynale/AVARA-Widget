import sys
import os
import asyncio
import logging

logging.basicConfig(level=logging.INFO, format='%(message)s')

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "."))

from app_logic import AppLogic
from config.loader import load_domain_config

async def test_search():
    # Explicitly load API key from .env since we're outside FastAPI lifecycle
    from dotenv import load_dotenv
    load_dotenv()
    
    logic = AppLogic()

    queries = ["что такое fable 5", "а от claude fable 5"]
    
    for q in queries:
        print(f"\n--- USER: {q} ---")
        generator = logic.ask_query(
            user_text=q,
            model="gpt-4o",
            rag_provider="none",
            enable_web_search=True
        )
        
        response_text = ""
        async for chunk in generator:
            response_text += chunk
            
        print(f"\n--- NIKA: {response_text} ---\n")

if __name__ == "__main__":
    asyncio.run(test_search())
