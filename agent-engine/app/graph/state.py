from __future__ import annotations

from typing import Annotated, Any, TypedDict
import operator


class GraphState(TypedDict, total=False):
    investigation_id: str
    org_id: str
    question: str
    scope: dict[str, Any]
    route: list[str]
    # Servers in scope. One question can span several machines (README §9,
    # phase 4: multi-server correlation); a single server_id scope is just the
    # one-element case.
    servers: list[str]
    # evidence accumulates across agent nodes
    evidence: Annotated[list[dict[str, Any]], operator.add]
    summary: str
    # Filled by root_cause when the finding is worth recording as an incident.
    incident: dict[str, Any]
