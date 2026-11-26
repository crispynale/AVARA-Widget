import yaml
import os
from functools import lru_cache

@lru_cache(maxsize=1)
def load_domain_config() -> dict:
    config_path = os.path.join(os.path.dirname(__file__), "domain.yaml")
    with open(config_path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)

def get_rag_keywords() -> set:
    return set(load_domain_config().get("rag_keywords", []))

def get_chitchat_exact() -> set:
    return set(load_domain_config().get("chitchat_exact", []))

def get_context_fields() -> list:
    return load_domain_config().get("context_fields", [])

def get_documents_path() -> str:
    return load_domain_config().get("documents_path", "data/documents/")

def get_index_cache_path() -> str:
    return load_domain_config().get("index_cache_path", "data/index_cache/")

def get_azure_index_name() -> str:
    return load_domain_config().get("azure_index_name", "azureblob-index")

def get_azure_content_field() -> str:
    return load_domain_config().get("azure_content_field", "content")

def get_enable_web_search() -> bool:
    return load_domain_config().get("enable_web_search", False)

