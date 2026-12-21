"""Streaming + action contracts. Mirror of shared/src/index.ts — keep in sync."""
from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel

# Action allowlist (kind: read auto-runs; mutate requires proposal + approval).
ACTIONS: dict[str, str] = {
    "get_processes": "read",
    "tail_logs": "read",
    "k8s_get_pods": "read",
    "restart_container": "mutate",
    "restart_nginx": "mutate",
    "clear_temp_files": "mutate",
    "scale_service": "mutate",
    "kill_process": "mutate",
    "k8s_rollout_restart": "mutate",
    "k8s_scale_deployment": "mutate",
}


def is_mutating(action: str) -> bool:
    return ACTIONS.get(action) == "mutate"


class InvestigateRequest(BaseModel):
    investigation_id: str
    org_id: str
    question: str
    scope: dict[str, Any] = {}


class RemediationProposal(BaseModel):
    action: str
    target: dict[str, Any]
    confidence: float
    rationale: str


class IncidentDraft(BaseModel):
    """What the Root-cause agent hands the Backend to open an incident."""

    title: str
    severity: Literal["info", "minor", "major", "critical"]
    root_cause: str | None = None


AgentNode = Literal["planner", "monitoring", "logs", "database", "hypotheses", "root_cause", "remediation"]


def sse(event: str, data: Any) -> dict[str, Any]:
    """Shape a custom stream event emitted from inside a graph node."""
    return {"event": event, "data": data}
