from __future__ import annotations

from typing import Any
import httpx

from ..config import settings


async def query_metrics(server_id: str, promql: str, window: str = "5m") -> dict[str, Any]:
    """Read-only Prometheus instant query (README §3.3). No approval needed.
    Scopes the query to the server via a label matcher when absent."""
    if "server_id" not in promql and "{" in promql:
        promql = promql.replace("{", f'{{server_id="{server_id}",', 1)
    async with httpx.AsyncClient(timeout=10) as client:
        try:
            resp = await client.get(
                f"{settings.prometheus_url}/api/v1/query", params={"query": promql}
            )
            resp.raise_for_status()
            data = resp.json()
        except httpx.HTTPError as e:
            return {"ok": False, "error": str(e), "result": []}
    result = data.get("data", {}).get("result", [])
    return {"ok": True, "window": window, "series": len(result), "result": result}
