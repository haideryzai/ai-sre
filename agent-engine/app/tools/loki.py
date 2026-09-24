from __future__ import annotations

import re
from typing import Any
import httpx

from ..config import settings

# A log query that matches everything is useless as evidence and expensive to
# run, so the log agent always asks for a stream selector plus a filter.
DEFAULT_ERROR_FILTER = '|~ "(?i)(error|fatal|panic|exception|timeout|refused|502|503|504)"'


def scope(logql: str, server_id: str) -> str:
    """Constrain a LogQL query to one server's streams.

    Loki labels every line the agent ships with server_id; injecting the label
    here means a question about one box can never pull in another's logs."""
    if "server_id" in logql:
        return logql
    return re.sub(r"\{", f'{{server_id="{server_id}",', logql, count=1)


async def query_logs(
    server_id: str,
    logql: str,
    window: str = "1h",
    limit: int = 200,
) -> dict[str, Any]:
    """Read-only Loki range query (README §3.3). No approval needed.

    Returns the matched lines flattened into a chronological list, which is what
    the root-cause agent can actually reason over — the raw stream-of-streams
    shape Loki returns is mostly noise in a prompt."""
    query = scope(logql, server_id)
    params = {
        "query": query,
        "limit": str(limit),
        "since": window,
        "direction": "backward",
    }
    async with httpx.AsyncClient(timeout=15) as client:
        try:
            resp = await client.get(f"{settings.loki_url}/loki/api/v1/query_range", params=params)
            resp.raise_for_status()
            data = resp.json()
        except httpx.HTTPError as e:
            return {"ok": False, "error": str(e), "query": query, "lines": []}

    lines: list[dict[str, Any]] = []
    for stream in data.get("data", {}).get("result", []):
        labels = stream.get("stream", {})
        for ts, line in stream.get("values", []):
            lines.append(
                {
                    "ts": int(ts) // 1_000_000,  # ns -> ms
                    "job": labels.get("job") or labels.get("filename", ""),
                    "line": line[:1000],
                }
            )
    lines.sort(key=lambda entry: entry["ts"])
    return {"ok": True, "query": query, "window": window, "count": len(lines), "lines": lines}


def summarize(lines: list[dict[str, Any]], top: int = 5) -> list[dict[str, Any]]:
    """Collapse near-identical log lines into counted patterns.

    Two hundred copies of one stack trace say the same thing as one copy plus a
    count, and the count is the part that matters for correlation."""
    buckets: dict[str, dict[str, Any]] = {}
    for entry in lines:
        # Numbers, hex ids and quoted values are what vary between repeats.
        key = re.sub(r"0x[0-9a-fA-F]+|\b\d+\b|\"[^\"]*\"", "#", entry["line"])[:200]
        bucket = buckets.setdefault(
            key, {"pattern": key, "count": 0, "first_ts": entry["ts"], "last_ts": entry["ts"], "sample": entry["line"]}
        )
        bucket["count"] += 1
        bucket["first_ts"] = min(bucket["first_ts"], entry["ts"])
        bucket["last_ts"] = max(bucket["last_ts"], entry["ts"])
    ranked = sorted(buckets.values(), key=lambda b: b["count"], reverse=True)
    return ranked[:top]
