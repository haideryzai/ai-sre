from __future__ import annotations

import asyncio
from typing import AsyncIterator


class MockProvider:
    """Deterministic provider used when no API key is configured. Lets the
    service boot and the streaming path be exercised without a real LLM."""

    name = "mock"

    async def stream(self, system: str, prompt: str) -> AsyncIterator[str]:
        text = await self.complete(system, prompt)
        for word in text.split(" "):
            await asyncio.sleep(0)
            yield word + " "

    async def complete(self, system: str, prompt: str) -> str:
        return (
            "[mock LLM] Based on the gathered evidence, the most likely root cause "
            "is resource saturation on the affected server. Configure an API key to "
            "enable real reasoning."
        )
