"""Regression: "provide space summary on the pc?" on a Docker-Desktop-on-Mac agent.

Before evidence-driven analysis the model blamed log accumulation and missing log
rotation from a single filesystem-usage number. These tests pin the new behavior
through the real graph, with only the tools and the model stubbed."""
import asyncio
import json

from app.graph import nodes
from app.graph.build import graph

SID = "5459033c-dbcd-4dc0-9651-56a601613e75"


def prom(value, **labels):
    return {"metric": labels, "value": [0, str(value)]}


async def fake_query_metrics(server_id, promql, window="5m"):
    if "node_cpu" in promql:
        r = [prom(3.1, instance="agent")]
    elif "node_memory" in promql:
        r = [prom(15.2, instance="agent")]
    else:
        r = [prom(67.6, device="/run/host_mark/private", fstype="fakeowner", mountpoint="/var/log")] + [
            prom(7.0, device="/dev/vda1", fstype="ext4", mountpoint=m)
            for m in ("/etc/hostname", "/etc/hosts", "/etc/resolv.conf", "/var/lib/aiops-agent")
        ]
    return {"ok": True, "query": f"scoped:{promql[:30]}", "window": window, "series": len(r), "result": r}


async def fake_query_events(org_id, server_id=None, limit=20):
    return {"ok": True, "events": []}


class FakeProvider:
    name = "fake"

    def __init__(self):
        self.calls: list[tuple[str, str, str]] = []

    async def complete(self, system, prompt):
        self.calls.append(("complete", system, prompt))
        if "hypotheses" in system and "JSON" in system:
            return json.dumps({"hypotheses": [
                {"statement": "Log files in /var/log are accumulating without rotation",
                 "kind": "problem", "supporting": ["E3", "E99"], "contradicting": [],
                 "to_confirm": "Measure per-directory size of /var/log over time"},
                {"statement": "CPU and memory are healthy; disk fullness is a host-level fact",
                 "kind": "healthy", "supporting": ["E1", "E2"], "contradicting": [],
                 "to_confirm": ""},
            ]})
        return '{"action": "none"}'

    async def stream(self, system, prompt):
        self.calls.append(("stream", system, prompt))
        yield "No cause could be established [E3]."


def run(monkeypatch):
    provider = FakeProvider()
    monkeypatch.setattr(nodes, "query_metrics", fake_query_metrics)
    monkeypatch.setattr(nodes, "query_events", fake_query_events)
    monkeypatch.setattr(nodes, "get_provider", lambda: provider)

    async def go():
        out = []
        state = {"investigation_id": "i", "org_id": "o", "question": "provide space summary on the pc?",
                 "scope": {"server_id": SID}, "evidence": []}
        async for chunk in graph.astream(state, stream_mode="custom"):
            out.append(chunk)
        return out

    return asyncio.run(go()), provider


def test_disk_question(monkeypatch):
    events, provider = run(monkeypatch)
    by = lambda name: [e["data"] for e in events if e["event"] == name]

    # Evidence: ids, queries, observations written by code.
    evidence = by("evidence")
    assert [e["id"] for e in evidence] == ["E1", "E2", "E3", "E4"]
    disk = next(e for e in evidence if e.get("metric") == "disk")
    assert disk["query"] and disk["source"] == "prometheus"
    assert "2 distinct filesystem" in disk["observation"]
    assert "whole filesystem" in disk["observation"]
    assert disk["signal"] == "normal"  # 67.6% is below the warning threshold
    assert any("fakeowner" in l and "VM" in l for l in disk["limitations"])
    assert any("per-directory" in l for l in disk["limitations"])
    timeline = evidence[-1]
    assert timeline["source"] == "timeline" and "no deploys" in timeline["observation"]

    # Hypotheses: invented citation dropped, unsupported cause flagged, healthy one supported.
    [payload] = by("hypotheses")
    hyps = {h["statement"][:12]: h for h in payload["hypotheses"]}
    log_h = hyps["Log files in"]
    assert log_h["confidence"]["label"] == "unsupported"
    assert log_h["supporting"] == []
    assert any("E99" in n for n in log_h["notes"])
    healthy = hyps["CPU and memo"]
    assert healthy["confidence"]["label"] in ("medium", "high")
    assert payload["hypotheses"][0] is healthy  # ranked first
    assert "calibrated" in payload["note"]
    assert any("Logs were not searched" in l for l in payload["limitations"])

    # Nothing severe enough to open an incident or propose a fix.
    assert by("incident") == [] and by("proposal") == []

    # The diagnosis prompt carries evidence ids, scored hypotheses and the limits,
    # and the instructions forbid uncited claims.
    _, system, prompt = next(c for c in provider.calls if c[0] == "stream")
    assert "[E2]" in system and "Never state a cause" in system
    assert "E3" in prompt and "unsupported" in prompt and "per-directory" in prompt
