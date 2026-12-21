"""Evidence items: what the investigation actually observed.

Every tool result becomes one item with a stable id (E1, E2, …), the query that
produced it, a time range, and an observation that CODE writes from the data —
the model never authors an observation. Items the model cites must exist here;
anything it cannot cite is an assumption and is presented as one.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

WARNING_PCT = 70.0
SATURATION_PCT = 85.0

# Mount types that mean "a folder shared from the host into a VM/container
# runtime". Their usage figures describe the host's disk, not the folder.
HOST_SHARED_FSTYPES = {"fakeowner", "virtiofs", "fuse.grpcfuse", "grpcfuse", "9p", "osxfs", "fuse.osxfs"}

COMPACT_KEYS = (
    "id", "source", "server_id", "service", "time_range", "query",
    "observation", "signal", "status", "limitations", "metric", "stream",
)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def evidence_item(
    eid: str,
    source: str,
    server_id: str,
    observation: str,
    signal: str,
    *,
    query: str | None = None,
    time_range: dict[str, str] | None = None,
    service: str | None = None,
    limitations: list[str] | None = None,
    **legacy: Any,
) -> dict[str, Any]:
    """signal: elevated | normal | info | unavailable."""
    return {
        "id": eid,
        "source": source,
        "server_id": server_id,
        "service": service,
        "time_range": time_range or {"at": now_iso()},
        "query": query,
        "observation": observation,
        "signal": signal,
        "status": "unavailable" if signal == "unavailable" else "observed",
        "limitations": limitations or [],
        **legacy,
    }


def compact(item: dict[str, Any]) -> dict[str, Any]:
    """What the UI and the model see: no raw payloads."""
    return {k: item[k] for k in COMPACT_KEYS if k in item}


def next_id(existing: list[dict[str, Any]], offset: int = 0) -> str:
    return f"E{len(existing) + offset + 1}"


def _level(pct: float) -> str:
    return "elevated" if pct >= WARNING_PCT else "normal"


def _series(result: dict[str, Any]) -> list[tuple[dict[str, str], float]]:
    out: list[tuple[dict[str, str], float]] = []
    for s in result.get("result", []) or []:
        v = s.get("value")
        if not v or len(v) < 2:
            continue
        try:
            out.append((s.get("metric", {}) or {}, float(v[1])))
        except (TypeError, ValueError):
            continue
    return out


def observe_metric(metric: str, result: dict[str, Any]) -> tuple[str, str, list[str]]:
    """(observation, signal, limitations) for one Prometheus saturation query."""
    if not result.get("ok"):
        return (f"The {metric} query failed: {result.get('error', 'unknown error')}", "unavailable",
                [f"{metric} could not be measured"])
    series = _series(result)
    if not series:
        return (f"The server reported no {metric} series.", "unavailable",
                [f"{metric} is not reported by this server"])

    if metric == "disk":
        return _observe_disk(series)

    label = {"cpu": "CPU busy", "memory": "Memory used"}.get(metric, metric)
    parts = [f"{label} {v:.1f}%" + (f" ({m['instance']})" if m.get("instance") else "") for m, v in series]
    return ("; ".join(parts) + ".", _level(max(v for _, v in series)), [])


def _observe_disk(series: list[tuple[dict[str, str], float]]) -> tuple[str, str, list[str]]:
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    for labels, value in series:
        key = (labels.get("device", "?"), labels.get("fstype", "?"))
        g = groups.setdefault(key, {"mounts": [], "values": []})
        g["mounts"].append(labels.get("mountpoint", "?"))
        g["values"].append(value)

    lines, limitations = [], []
    for (device, fstype), g in sorted(groups.items(), key=lambda kv: -max(kv[1]["values"])):
        fs = fstype if device == "?" else f"{fstype} {device}"
        lines.append(f"{fs}: {', '.join(sorted(g['mounts']))} — {max(g['values']):.1f}% used")
        if fstype in HOST_SHARED_FSTYPES:
            limitations.append(
                f"{', '.join(sorted(g['mounts']))} is a '{fstype}' mount, typically a folder shared from a "
                "host into a VM or container; its usage figure is for the host's disk, not for that folder, "
                "and the agent may be running inside a VM rather than on the host itself"
            )
    limitations.append("Disk percentages cover whole filesystems; per-directory usage and growth rate are not measured")
    obs = (f"{len(series)} mountpoints on {len(groups)} distinct filesystem(s): " + " | ".join(lines)
           + ". Each percentage is for the whole filesystem and does not say what is using the space.")
    return obs, _level(max(v for _, v in series)), limitations


def observe_logs(result: dict[str, Any], patterns: list[dict[str, Any]]) -> tuple[str, str, list[str]]:
    if not result.get("ok"):
        return f"The log query failed: {result.get('error', 'unknown error')}", "unavailable", ["logs could not be searched"]
    count = result.get("count", 0)
    if not patterns:
        return "No error-shaped log lines matched in the window.", "normal", []
    top = patterns[0]
    return (f"{count} error-shaped lines in {len(patterns)} pattern(s); most frequent: "
            f"{top['count']}× \"{str(top['sample'])[:160]}\"."), "elevated", []


def observe_events(events: list[dict[str, Any]], ok: bool) -> tuple[str, str, list[str]]:
    if not ok:
        return "The change timeline could not be read.", "unavailable", ["deploy/config history could not be read"]
    if not events:
        return "The timeline records no deploys, config changes or scaling events for this server.", "info", []
    names = ", ".join(str(e.get("summary") or e.get("kind") or "event")[:60] for e in events[:3])
    return f"{len(events)} recorded change(s); latest: {names}.", "info", []
