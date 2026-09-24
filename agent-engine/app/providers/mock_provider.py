from __future__ import annotations

import asyncio
from typing import AsyncIterator


class MockProvider:
    """Deterministic provider used when no API key is configured. Lets the
    service boot and the streaming path be exercised without a real LLM.

    It answers in the shape each node asks for — prose for a diagnosis, SQL for
    the database agent, proposal JSON for the remediation agent — so the whole
    graph, including the approval flow, is exercisable end to end with
    LLM_PROVIDER=mock."""

    name = "mock"

    async def stream(self, system: str, prompt: str) -> AsyncIterator[str]:
        text = await self.complete(system, prompt)
        for word in text.split(" "):
            await asyncio.sleep(0)
            yield word + " "

    async def complete(self, system: str, prompt: str) -> str:
        if "proposal" in system.lower() and "json" in system.lower():
            # A container restart is the least invasive allowlisted action, and
            # the canned rationale makes clear where it came from.
            return (
                '{"action": "restart_container", "target": {"container": "api-prod"}, '
                '"confidence": 0.62, "rationale": "[mock LLM] Saturation with no matching '
                'deploy in the timeline; a restart clears a leaking worker. Replace the mock '
                'provider with a real one before trusting this."}'
            )
        if "select" in system.lower() and "sql" in system.lower():
            return "SELECT 1 AS mock_metric"
        return (
            "[mock LLM] Based on the gathered evidence, the most likely root cause "
            "is resource saturation on the affected server. Configure an API key to "
            "enable real reasoning."
        )
