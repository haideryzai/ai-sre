from __future__ import annotations

from typing import Annotated, Any, TypedDict
import operator


class GraphState(TypedDict, total=False):
    investigation_id: str
    org_id: str
    question: str
    scope: dict[str, Any]
    route: list[str]
    # evidence accumulates across agent nodes
    evidence: Annotated[list[dict[str, Any]], operator.add]
    summary: str
