from __future__ import annotations

from langgraph.graph import StateGraph, START, END

from .state import GraphState
from .nodes import planner, monitoring, logs, database, hypotheses, root_cause, remediation


def _after_monitoring(state: GraphState) -> str:
    route = state.get("route") or []
    if "logs" in route:
        return "logs"
    if "database" in route:
        return "database"
    return "hypotheses"


def _after_logs(state: GraphState) -> str:
    return "database" if "database" in (state.get("route") or []) else "hypotheses"


def build_graph():
    """The investigation graph (docs/ARCHITECTURE.md §3.2).

        planner -> monitoring -> [logs] -> [database] -> hypotheses -> root_cause -> remediation

    The planner picks the route; the bracketed nodes only run when the question
    calls for them, which keeps a plain "why is CPU high" question from paying
    for a log sweep and a database round trip.

    Remediation emits a proposal and stops. The approval gate is deliberately
    *not* a graph interrupt: the backend stores the proposal, checks the action
    policy and dispatches after a human approves (docs/ARCHITECTURE.md §11, open question 2).
    That keeps the engine stateless and means a restart cannot strand a run
    half-way through an approval."""
    g = StateGraph(GraphState)
    g.add_node("planner", planner)
    g.add_node("monitoring", monitoring)
    g.add_node("logs", logs)
    g.add_node("database", database)
    g.add_node("hypotheses", hypotheses)
    g.add_node("root_cause", root_cause)
    g.add_node("remediation", remediation)

    g.add_edge(START, "planner")
    g.add_edge("planner", "monitoring")
    g.add_conditional_edges(
        "monitoring",
        _after_monitoring,
        {"logs": "logs", "database": "database", "hypotheses": "hypotheses"},
    )
    g.add_conditional_edges(
        "logs",
        _after_logs,
        {"database": "database", "hypotheses": "hypotheses"},
    )
    g.add_edge("database", "hypotheses")
    g.add_edge("hypotheses", "root_cause")
    g.add_edge("root_cause", "remediation")
    g.add_edge("remediation", END)
    return g.compile()


graph = build_graph()
