from __future__ import annotations

from typing import Any
import httpx

from ..config import settings
from ..contracts import is_mutating


class MutatingActionError(Exception):
    """Raised if the engine attempts to dispatch a mutating action directly.
    Mutating actions are only representable as proposals (docs/ARCHITECTURE.md §3.3)."""


async def dispatch_tool(org_id: str, server_id: str, tool: str, args: dict[str, Any]) -> dict[str, Any]:
    """Active read-only tool dispatch via the Backend. The Backend independently
    rejects mutating actions; we also guard here so the engine has no code path
    that executes a mutation without approval."""
    if is_mutating(tool):
        raise MutatingActionError(f"{tool} is mutating; emit a proposal instead")
    async with httpx.AsyncClient(timeout=35) as client:
        resp = await client.post(
            f"{settings.backend_url}/internal/tools/dispatch",
            headers={"X-Internal-Secret": settings.internal_api_secret},
            json={"org_id": org_id, "server_id": server_id, "tool": tool, "args": args},
        )
        resp.raise_for_status()
        return resp.json()
