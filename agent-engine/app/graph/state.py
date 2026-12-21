from __future__ import annotations

from typing import Annotated, Any, TypedDict
import operator


class GraphState(TypedDict, total=False):
    investigation_id: str
    org_id: str
    question: str
    scope: dict[str, Any]
    route: list[str]
    # Servers in scope. One question can span several machines (docs/ARCHITECTURE.md §9,
    # phase 4: multi-server correlation); a single server_id scope is just the
    # one-element case.
    servers: list[str]
    # evidence accumulates across agent nodes
    evidence: Annotated[list[dict[str, Any]], operator.add]
    summary: str
    # Scored hypotheses and what could not be measured, from the hypotheses node.
    hypotheses: list[dict[str, Any]]
    limitations: list[str]
    # Filled by root_cause when the finding is worth recording as an incident.
    incident: dict[str, Any]
