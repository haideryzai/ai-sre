from __future__ import annotations

from typing import Any
import httpx

from ..config import settings
from .scope import ScopeError, scope_promql


async def query_metrics(server_id: str, promql: str, window: str = "5m") -> dict[str, Any]:
    """Read-only Prometheus instant query (docs/ARCHITECTURE.md §3.3). No approval needed.
    Every selector is scoped to the server; a query that cannot be scoped is
    refused rather than run. The query actually executed is returned so it can
    be cited as evidence."""
    try:
        promql = scope_promql(promql, server_id)
    except ScopeError as e:
        return {"ok": False, "error": f"query refused: {e}", "query": promql, "result": []}
    async with httpx.AsyncClient(timeout=10) as client:
        try:
            resp = await client.get(
                f"{settings.prometheus_url}/api/v1/query", params={"query": promql}
            )
            resp.raise_for_status()
            data = resp.json()
        except httpx.HTTPError as e:
            return {"ok": False, "error": str(e), "query": promql, "result": []}
    result = data.get("data", {}).get("result", [])
    return {"ok": True, "query": promql, "window": window, "series": len(result), "result": result}
