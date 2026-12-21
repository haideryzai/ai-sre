from __future__ import annotations

import json
import re
import time
from typing import Any

from langgraph.config import get_stream_writer

from ..contracts import ACTIONS, is_mutating, sse
from ..providers.factory import get_provider
from ..tools.database import ReadOnlyQueryError, list_connections, query_database
from ..tools.loki import DEFAULT_ERROR_FILTER, query_logs, summarize
from ..tools.prometheus import query_metrics
from ..tools.timeline import query_events
from .state import GraphState
from .untrusted import untrusted_block, with_notice

# Standard saturation signals the monitoring agent checks.
MONITORING_QUERIES = {
    "cpu": "100 - (avg by (instance) (rate(node_cpu_seconds_total{mode=\"idle\"}[5m])) * 100)",
    "memory": "100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)",
    "disk": "100 * (1 - node_filesystem_avail_bytes / node_filesystem_size_bytes)",
}

# Log streams worth reading for an operational question, in the order they tend
# to be useful. Each is filtered for error-shaped lines. Every selector here is
# label-only and carries no server_id, so scope() injects one — a selector that
# already named server_id would be passed through untouched and could reach
# another tenant's streams.
LOG_STREAMS = [
    ("system", '{job="varlogs"}'),
    ("any", '{job=~".+"}'),
]


def _server_id(state: GraphState) -> str:
    servers = state.get("servers") or []
    if servers:
        return servers[0]
    return str((state.get("scope") or {}).get("server_id", "unknown"))


def _servers(state: GraphState) -> list[str]:
    """Every server in scope. Accepts `server_ids` (multi) or `server_id`."""
    scope = state.get("scope") or {}
    ids = scope.get("server_ids")
    if isinstance(ids, list) and ids:
        return [str(i) for i in ids]
    single = scope.get("server_id")
    return [str(single)] if single else []


async def planner(state: GraphState) -> dict[str, Any]:
    """Classify the question and choose a route + scope (README §3.2)."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "planner", "status": "running"}))

    q = state["question"].lower()
    route: list[str] = ["monitoring"]
    if any(w in q for w in ("log", "error", "502", "503", "exception", "trace", "crash", "restart")):
        route.append("logs")
    if any(w in q for w in ("revenue", "orders", "signups", "business", "conversion", "checkout")):
        route.append("database")

    servers = _servers(state)
    scope_note = (
        f"{len(servers)} servers" if len(servers) > 1 else (servers[0] if servers else "no server selected")
    )
    writer(sse("token", {"text": f"Planning investigation. Route: {', '.join(route)}. Scope: {scope_note}.\n"}))
    writer(sse("step", {"node": "planner", "status": "done"}))
    return {"route": route, "servers": servers}


async def monitoring(state: GraphState) -> dict[str, Any]:
    """Query Prometheus for saturation offenders (CPU/memory/disk).

    Runs per server in scope so a multi-server question produces evidence the
    root-cause node can compare side by side."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "monitoring", "status": "running"}))
    servers = state.get("servers") or [_server_id(state)]
    evidence: list[dict[str, Any]] = []

    for server_id in servers:
        for metric, promql in MONITORING_QUERIES.items():
            writer(sse("tool_call", {"tool": "query_metrics", "args": {"metric": metric, "server_id": server_id}}))
            t0 = time.monotonic()
            result = await query_metrics(server_id, promql)
            ms = int((time.monotonic() - t0) * 1000)
            writer(sse("tool_result", {"tool": "query_metrics", "ms": ms, "ok": result["ok"]}))
            evidence.append(
                {"source": "prometheus", "server_id": server_id, "metric": metric, "data": result}
            )

    writer(sse("step", {"node": "monitoring", "status": "done"}))
    return {"evidence": evidence}


async def logs(state: GraphState) -> dict[str, Any]:
    """Log-analysis agent: pull error-shaped lines from Loki and collapse them
    into counted patterns with a time range (README §3.2)."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "logs", "status": "running"}))
    servers = state.get("servers") or [_server_id(state)]
    evidence: list[dict[str, Any]] = []

    for server_id in servers:
        for name, selector in LOG_STREAMS:
            logql = f"{selector} {DEFAULT_ERROR_FILTER}"
            writer(sse("tool_call", {"tool": "query_logs", "args": {"stream": name, "server_id": server_id}}))
            t0 = time.monotonic()
            result = await query_logs(server_id, logql)
            ms = int((time.monotonic() - t0) * 1000)
            writer(sse("tool_result", {"tool": "query_logs", "ms": ms, "ok": result["ok"]}))
            if not result["ok"]:
                evidence.append({"source": "loki", "server_id": server_id, "stream": name, "error": result.get("error")})
                continue
            patterns = summarize(result["lines"])
            evidence.append(
                {
                    "source": "loki",
                    "server_id": server_id,
                    "stream": name,
                    "matched": result["count"],
                    "patterns": patterns,
                }
            )
            if patterns:
                top = patterns[0]
                writer(
                    sse(
                        "token",
                        {"text": f"Logs: {top['count']}x \"{top['sample'][:120]}\"\n"},
                    )
                )
                # The first stream that yields something is enough; the
                # catch-all selector would only repeat it.
                break

    writer(sse("step", {"node": "logs", "status": "done"}))
    return {"evidence": evidence}


DB_SYSTEM = (
    "You write a single read-only PostgreSQL SELECT that answers a business "
    "question about an application's own database. Reply with SQL only — no "
    "prose, no markdown fence, no trailing semicolon. If the schema is unknown, "
    "query information_schema to discover it."
)


async def database(state: GraphState) -> dict[str, Any]:
    """Database agent: answer business-metric questions from the customer's own
    database, read-only, through the backend (README §3.2)."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "database", "status": "running"}))
    org_id = state["org_id"]
    evidence: list[dict[str, Any]] = []

    connections = await list_connections(org_id)
    if not connections:
        writer(
            sse(
                "token",
                {"text": "No customer database is registered, so the business-metric branch was skipped.\n"},
            )
        )
        writer(sse("step", {"node": "database", "status": "done"}))
        return {"evidence": [{"source": "database", "skipped": "no connection registered"}]}

    connection = connections[0]
    provider = get_provider()
    sql = (await provider.complete(DB_SYSTEM, f"Question: {state['question']}")).strip()
    sql = re.sub(r"^```(?:sql)?|```$", "", sql, flags=re.MULTILINE).strip()

    try:
        writer(
            sse(
                "tool_call",
                {"tool": "query_database", "args": {"connection": connection["name"], "sql": sql[:200]}},
            )
        )
        t0 = time.monotonic()
        result = await query_database(org_id, connection["id"], sql, state.get("investigation_id"))
        ms = int((time.monotonic() - t0) * 1000)
        writer(sse("tool_result", {"tool": "query_database", "ms": ms, "ok": result.get("ok", False)}))
        evidence.append({"source": "database", "connection": connection["name"], "sql": sql, "data": result})
    except ReadOnlyQueryError as e:
        # The model proposed something that is not a read. Record it and move
        # on — the investigation is still useful without this branch.
        writer(sse("tool_result", {"tool": "query_database", "ms": 0, "ok": False}))
        evidence.append({"source": "database", "rejected_sql": sql, "reason": str(e)})

    writer(sse("step", {"node": "database", "status": "done"}))
    return {"evidence": evidence}


ROOT_CAUSE_SYSTEM = (
    "You are an SRE root-cause analyst. Given telemetry evidence, log patterns and a "
    "timeline of recent deploys and config changes, give a concise, evidence-backed "
    "diagnosis. State the most likely root cause and the signals that support it. "
    "If a change in the timeline lines up with when the signals turned bad, say so "
    "explicitly. Do not propose executing any commands."
)


async def root_cause(state: GraphState) -> dict[str, Any]:
    """Correlate gathered evidence against the change timeline, streaming tokens,
    and record an incident when the finding warrants one."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "root_cause", "status": "running"}))

    # "What changed" is the other half of the correlation.
    writer(sse("tool_call", {"tool": "query_events", "args": {"server_id": _server_id(state)}}))
    t0 = time.monotonic()
    timeline = await query_events(state["org_id"], _server_id(state))
    writer(
        sse(
            "tool_result",
            {"tool": "query_events", "ms": int((time.monotonic() - t0) * 1000), "ok": timeline["ok"]},
        )
    )

    provider = get_provider()
    prompt = (
        f"Question: {state['question']}\n\n"
        f"Evidence:\n{untrusted_block('evidence', state.get('evidence', []))}\n\n"
        f"Recent changes:\n{untrusted_block('timeline', timeline.get('events', []))}\n\n"
        "Give the diagnosis."
    )

    parts: list[str] = []
    async for delta in provider.stream(with_notice(ROOT_CAUSE_SYSTEM), prompt):
        parts.append(delta)
        writer(sse("token", {"text": delta}))

    summary = "".join(parts).strip()
    incident = _incident_from(state, summary)
    if incident:
        writer(sse("incident", incident))

    writer(sse("step", {"node": "root_cause", "status": "done"}))
    return {
        "summary": summary,
        "incident": incident or {},
        "evidence": [{"source": "timeline", "data": timeline.get("events", [])}],
    }


# Utilisation at or above this is treated as a real problem rather than noise.
SATURATION_PCT = 85.0
WARNING_PCT = 70.0


def _metric_values(state: GraphState, metric: str) -> list[tuple[str, float]]:
    """Every (server_id, value) sample gathered for one metric."""
    out: list[tuple[str, float]] = []
    for item in state.get("evidence", []):
        if item.get("source") != "prometheus" or item.get("metric") != metric:
            continue
        for series in item.get("data", {}).get("result", []) or []:
            value = series.get("value")
            if not value or len(value) < 2:
                continue
            try:
                out.append((str(item.get("server_id", "")), float(value[1])))
            except (TypeError, ValueError):
                continue
    return out


def _log_patterns(state: GraphState) -> list[dict[str, Any]]:
    patterns: list[dict[str, Any]] = []
    for item in state.get("evidence", []):
        if item.get("source") == "loki":
            patterns.extend(item.get("patterns", []))
    return patterns


def _incident_from(state: GraphState, summary: str) -> dict[str, Any] | None:
    """Decide whether this investigation found something worth recording.

    Severity comes from the evidence, not from the prose: a model that writes
    the word "critical" should not be able to raise a critical incident on its
    own, and an investigation that found nothing wrong should not open one at
    all."""
    worst = 0.0
    hot_metric = ""
    for metric in ("cpu", "memory", "disk"):
        for _server, value in _metric_values(state, metric):
            if value > worst:
                worst, hot_metric = value, metric

    errors = sum(p.get("count", 0) for p in _log_patterns(state))

    if worst >= SATURATION_PCT:
        severity = "critical" if worst >= 95 else "major"
    elif worst >= WARNING_PCT or errors >= 50:
        severity = "minor"
    elif errors > 0:
        severity = "info"
    else:
        return None  # nothing wrong; do not open an incident

    question = state.get("question", "Investigation")
    title = question if len(question) <= 120 else question[:117] + "…"
    detail = f"{hot_metric} at {worst:.0f}%" if hot_metric else f"{errors} error log lines"
    return {
        "title": title,
        "severity": severity,
        "root_cause": (summary[:2000] or f"Detected {detail}."),
    }


REMEDIATION_SYSTEM = (
    "You are an SRE remediation planner. You never execute anything: you emit one "
    "structured proposal that a human will approve or reject. Reply with a single "
    "JSON object and nothing else, shaped:\n"
    '{"action": "<one of: %s>", "target": {"server_id": "<id>", ...}, '
    '"confidence": <0..1>, "rationale": "<one or two sentences>"}\n'
    "Choose the least invasive action that addresses the diagnosis. If no allowlisted "
    'action fits, reply exactly {"action": "none"}.'
) % ", ".join(a for a, kind in ACTIONS.items() if kind == "mutate")


async def remediation(state: GraphState) -> dict[str, Any]:
    """Propose a fix — never execute one (README §3.2, §7.4).

    The approval gate lives in the backend, not here: the backend stores the
    proposal as `pending`, evaluates the action policy, and dispatches only
    after a human clicks approve (or an explicit pre-approval policy matches).
    That answers open question §11.2 in favour of the simpler operational
    model — the graph does not hold an interrupt open waiting for a human."""
    writer = get_stream_writer()
    writer(sse("step", {"node": "remediation", "status": "running"}))

    incident = state.get("incident") or {}
    if not incident:
        writer(sse("token", {"text": "\nNothing to remediate: no problem severe enough to act on.\n"}))
        writer(sse("step", {"node": "remediation", "status": "done"}))
        return {}

    server_id = _server_id(state)
    provider = get_provider()
    prompt = (
        f"Diagnosis: {state.get('summary', '')}\n\n"
        f"Server id: {server_id}\n"
        f"Evidence:\n{untrusted_block('evidence', state.get('evidence', []))}\n\n"
        "Emit the proposal JSON."
    )
    raw = await provider.complete(with_notice(REMEDIATION_SYSTEM), prompt)
    proposal = _parse_proposal(raw, server_id)

    if proposal is None:
        writer(sse("token", {"text": "\nNo allowlisted action fits this diagnosis; leaving it to a human.\n"}))
        writer(sse("step", {"node": "remediation", "status": "done"}))
        return {}

    writer(sse("proposal", proposal))
    writer(sse("step", {"node": "remediation", "status": "done"}))
    return {}


def _parse_proposal(raw: str, server_id: str) -> dict[str, Any] | None:
    """Parse and validate a model-authored proposal.

    Everything about this is defensive. The action must be on the mutating
    allowlist, the target must name the server we investigated, and the
    confidence must be a real number in range. Anything else is dropped rather
    than repaired — a malformed proposal is not evidence of what to do."""
    match = re.search(r"\{.*\}", raw, re.DOTALL)
    if not match:
        return None
    try:
        parsed = json.loads(match.group(0))
    except json.JSONDecodeError:
        return None
    if not isinstance(parsed, dict):
        return None

    action = parsed.get("action")
    if not isinstance(action, str) or not is_mutating(action):
        return None  # covers "none", read actions, and anything invented

    target = parsed.get("target")
    target = dict(target) if isinstance(target, dict) else {}
    # The engine decides which server the proposal is about, not the model.
    target["server_id"] = server_id

    try:
        confidence = float(parsed.get("confidence", 0.5))
    except (TypeError, ValueError):
        confidence = 0.5
    confidence = min(max(confidence, 0.0), 1.0)

    rationale = parsed.get("rationale")
    if not isinstance(rationale, str) or not rationale.strip():
        rationale = "No rationale given by the planner."

    return {
        "action": action,
        "target": target,
        "confidence": confidence,
        "rationale": rationale.strip()[:1000],
    }
