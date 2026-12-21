from __future__ import annotations

from typing import AsyncIterator, Protocol, runtime_checkable


@runtime_checkable
class LLMProvider(Protocol):
    """Swappable provider interface (docs/ARCHITECTURE.md §3.4). Keep model + keys in config;
    never hardcode a provider into graph logic."""

    name: str

    def stream(self, system: str, prompt: str) -> AsyncIterator[str]:
        """Yield text token deltas."""
        ...

    async def complete(self, system: str, prompt: str) -> str:
        """Return the full completion."""
        ...
