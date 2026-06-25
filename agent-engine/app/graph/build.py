from __future__ import annotations

from langgraph.graph import StateGraph, START, END

from .state import GraphState
from .nodes import planner, monitoring, root_cause


def build_graph():
    """Phase-1 graph: planner -> monitoring -> root_cause.

    Logs / database / remediation / approval-interrupt nodes slot in here in
    later phases (README §3.2) without changing the streaming contract."""
    g = StateGraph(GraphState)
    g.add_node("planner", planner)
    g.add_node("monitoring", monitoring)
    g.add_node("root_cause", root_cause)

    g.add_edge(START, "planner")
    g.add_edge("planner", "monitoring")
    g.add_edge("monitoring", "root_cause")
    g.add_edge("root_cause", END)
    return g.compile()


graph = build_graph()
