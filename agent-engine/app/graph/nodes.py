from __future__ import annotations

import time
from typing import Any

from langgraph.config import get_stream_writer

from ..contracts import sse
from ..providers.factory import get_provider
from ..tools.prometheus import query_metrics
from .state import GraphState

# Standard saturation signals the monitoring agent checks.
MONITORING_QUERIES = {
    "cpu": "100 - (avg by (instance) (rate(node_cpu_seconds_total{mode=\"idle\"}[5m])) * 100)",
    "memory": "100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)",
    "disk": "100 * (1 - node_filesystem_avail_bytes / node_filesystem_size_bytes)",
}


def _server_id(state: GraphState) -> str:
    return str((state.get("scope") or {}).get("server_id", "unknown"))


async def planner(state: GraphState) -> dict[str, Any]:
    """Classify the question and choose a route + scope (README §3.2)."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "planner", "status": "running"}))

    q = state["question"].lower()
    route: list[str] = ["monitoring"]
    if any(w in q for w in ("log", "error", "502", "exception", "trace")):
        route.append("logs")
    if any(w in q for w in ("revenue", "orders", "signups", "business")):
        route.append("database")

    writer(sse("token", {"text": f"Planning investigation. Route: {', '.join(route)}.\n"}))
    writer(sse("step", {"node": "planner", "status": "done"}))
    return {"route": route}


async def monitoring(state: GraphState) -> dict[str, Any]:
    """Query Prometheus for saturation offenders (CPU/memory/disk)."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "monitoring", "status": "running"}))
    server_id = _server_id(state)
    evidence: list[dict[str, Any]] = []

    for metric, promql in MONITORING_QUERIES.items():
        writer(sse("tool_call", {"tool": "query_metrics", "args": {"metric": metric, "server_id": server_id}}))
        t0 = time.monotonic()
        result = await query_metrics(server_id, promql)
        ms = int((time.monotonic() - t0) * 1000)
        writer(sse("tool_result", {"tool": "query_metrics", "ms": ms, "ok": result["ok"]}))
        evidence.append({"source": "prometheus", "metric": metric, "data": result})

    writer(sse("step", {"node": "monitoring", "status": "done"}))
    return {"evidence": evidence}


async def root_cause(state: GraphState) -> dict[str, Any]:
    """Correlate gathered evidence into a diagnosis, streaming tokens."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "root_cause", "status": "running"}))

    provider = get_provider()
    system = (
        "You are an SRE root-cause analyst. Given telemetry evidence, give a concise, "
        "evidence-backed diagnosis. State the most likely root cause and the signals "
        "that support it. Do not propose executing any commands."
    )
    prompt = (
        f"Question: {state['question']}\n\n"
        f"Evidence (JSON): {state.get('evidence', [])}\n\n"
        "Give the diagnosis."
    )

    parts: list[str] = []
    async for delta in provider.stream(system, prompt):
        parts.append(delta)
        writer(sse("token", {"text": delta}))

    summary = "".join(parts).strip()
    writer(sse("step", {"node": "root_cause", "status": "done"}))
    return {"summary": summary}
