from __future__ import annotations

import logging

from ..config import settings
from .base import LLMProvider
from .mock_provider import MockProvider

log = logging.getLogger("agent-engine")


def get_provider() -> LLMProvider:
    """Select the configured provider. Falls back to the mock provider when the
    chosen provider has no API key, so the service stays bootable in dev."""
    provider = settings.llm_provider.lower()

    if provider == "anthropic" and settings.anthropic_api_key:
        from .anthropic_provider import AnthropicProvider

        return AnthropicProvider(settings.anthropic_api_key, settings.llm_model)

    if provider == "openai" and settings.openai_api_key:
        from .openai_provider import OpenAIProvider

        return OpenAIProvider(settings.openai_api_key, settings.openai_model)

    if provider not in ("anthropic", "openai", "mock"):
        log.warning("unknown LLM_PROVIDER=%s, using mock", provider)
    elif provider != "mock":
        log.warning("no API key for provider=%s, using mock", provider)
    return MockProvider()
