from __future__ import annotations

from typing import Any
import httpx

from ..config import settings


class ReadOnlyQueryError(Exception):
    """Raised for a statement the engine will not even send to the backend."""


def assert_read_only(sql: str) -> str:
    """Refuse anything that is not a single read statement.

    The backend enforces this again — it is the trust boundary, and it opens the
    transaction READ ONLY. Checking here too means the engine has no code path
    that so much as transmits a write."""
    stripped = sql.strip().rstrip(";").strip()
    if ";" in stripped:
        raise ReadOnlyQueryError("only a single statement may be executed")
    if not stripped.lower().startswith(("select", "with")):
        raise ReadOnlyQueryError("only SELECT queries are allowed")
    return stripped


async def list_connections(org_id: str) -> list[dict[str, Any]]:
    """Customer databases this org registered. DSNs never leave the backend."""
    async with httpx.AsyncClient(timeout=15) as client:
        try:
            resp = await client.get(
                f"{settings.backend_url}/internal/db/connections",
                headers={"X-Internal-Secret": settings.internal_api_secret},
                params={"org_id": org_id},
            )
            resp.raise_for_status()
            return resp.json()
        except httpx.HTTPError:
            return []


async def query_database(
    org_id: str,
    connection_id: str,
    sql: str,
    investigation_id: str | None = None,
) -> dict[str, Any]:
    """Read-only query against a customer DB, routed through the Backend."""
    statement = assert_read_only(sql)
    async with httpx.AsyncClient(timeout=40) as client:
        try:
            resp = await client.post(
                f"{settings.backend_url}/internal/db/query",
                headers={"X-Internal-Secret": settings.internal_api_secret},
                json={
                    "org_id": org_id,
                    "connection_id": connection_id,
                    "sql": statement,
                    "investigation_id": investigation_id,
                },
            )
            resp.raise_for_status()
            return resp.json()
        except httpx.HTTPError as e:
            return {"ok": False, "error": str(e), "rows": [], "row_count": 0}
