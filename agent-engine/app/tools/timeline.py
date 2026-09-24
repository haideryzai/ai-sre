from __future__ import annotations

from typing import Any
import httpx

from ..config import settings


async def query_events(org_id: str, server_id: str | None = None, limit: int = 20) -> dict[str, Any]:
    """Deploy / config / scale timeline, read through the Backend.

    "What changed?" is the first question of any root-cause analysis, and the
    answer does not live in Prometheus or Loki — it lives in the platform event
    table the backend owns."""
    params: dict[str, Any] = {"org_id": org_id, "limit": limit}
    if server_id and server_id != "unknown":
        params["server_id"] = server_id
    async with httpx.AsyncClient(timeout=15) as client:
        try:
            resp = await client.get(
                f"{settings.backend_url}/internal/events",
                headers={"X-Internal-Secret": settings.internal_api_secret},
                params=params,
            )
            resp.raise_for_status()
            events = resp.json()
        except httpx.HTTPError as e:
            return {"ok": False, "error": str(e), "events": []}
    return {"ok": True, "count": len(events), "events": events}
