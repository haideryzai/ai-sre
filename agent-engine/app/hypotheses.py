"""Hypotheses: proposed by the model, judged by code.

The model may only propose and cite. Whether a citation is valid, how much it
counts, and the resulting confidence are computed here from the evidence
signals. The number is a heuristic estimate for ranking, NOT a calibrated
probability, and is always labelled as such.
"""
from __future__ import annotations

import json
import re
from typing import Any

from .evidence import compact

CONFIDENCE_NOTE = "Heuristic estimate derived from the cited evidence; not a calibrated probability."

HYPOTHESES_SYSTEM = (
    "You are an SRE analyst. From the evidence items provided, propose up to 4 competing "
    "hypotheses that could answer the question. Reply with ONE JSON object and nothing else:\n"
    '{"hypotheses": [{"statement": "<one sentence>", "kind": "problem" | "healthy", '
    '"supporting": ["E1"], "contradicting": ["E2"], "to_confirm": "<what to measure next>"}]}\n'
    "Rules: cite only evidence ids that appear in the input; do not cite evidence that does not "
    "bear on the statement; a hypothesis with no supporting evidence must have an empty "
    '"supporting" list; if the evidence shows nothing abnormal include a "healthy" hypothesis; '
    "never invent measurements, logs or events. Every hypothesis must be an answer to the question "
    "asked — do not propose hypotheses about unrelated resources just because their evidence is "
    "available."
)


def parse_hypotheses(raw: str) -> list[dict[str, Any]]:
    match = re.search(r"\{.*\}", raw or "", re.DOTALL)
    if not match:
        return []
    try:
        data = json.loads(match.group(0))
    except json.JSONDecodeError:
        return []
    items = data.get("hypotheses") if isinstance(data, dict) else None
    return [h for h in items if isinstance(h, dict)] if isinstance(items, list) else []


def _ids(value: Any) -> list[str]:
    return [v for v in value if isinstance(v, str)] if isinstance(value, list) else []


def score_hypotheses(proposed: list[dict[str, Any]], evidence: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Validate citations and derive confidence. Returns hypotheses ranked best-first."""
    by_id = {e["id"]: e for e in evidence if "id" in e}
    out: list[dict[str, Any]] = []

    for n, h in enumerate(proposed[:4], start=1):
        statement = str(h.get("statement", "")).strip()[:400]
        if not statement:
            continue
        kind = "healthy" if h.get("kind") == "healthy" else "problem"
        supporting, contradicting, notes = [], [], []
        score = 0.0

        for eid in dict.fromkeys(_ids(h.get("supporting"))):
            e = by_id.get(eid)
            if not e:
                notes.append(f"Dropped citation {eid}: no such evidence")
                continue
            signal = e.get("signal")
            if kind == "problem":
                weight = {"elevated": 2.0, "info": 0.5}.get(signal, 0.0)
            else:
                weight = {"normal": 1.5, "info": 0.5}.get(signal, 0.0)
            if weight == 0.0:
                notes.append(f"{eid} was cited as support but its signal is '{signal}', so it does not count")
                continue
            supporting.append(eid)
            score += weight

        for eid in dict.fromkeys(_ids(h.get("contradicting"))):
            e = by_id.get(eid)
            if not e:
                notes.append(f"Dropped citation {eid}: no such evidence")
                continue
            signal = e.get("signal")
            opposed = signal == "normal" if kind == "problem" else signal == "elevated"
            if not opposed:
                notes.append(f"{eid} was cited as contradicting but its signal is '{signal}', so it does not count")
                continue
            contradicting.append(eid)
            score -= 1.5

        if not supporting:
            label = "unsupported"
        elif score >= 3.0:
            label = "high"
        elif score >= 1.5:
            label = "medium"
        elif score > 0:
            label = "low"
        else:
            label = "unsupported"

        out.append({
            "id": f"H{n}",
            "statement": statement,
            "kind": kind,
            "supporting": supporting,
            "contradicting": contradicting,
            "confidence": {
                "label": label,
                "estimate": round(min(max(score / 4.0, 0.0), 1.0), 2),
                "basis": CONFIDENCE_NOTE,
            },
            "to_confirm": str(h.get("to_confirm", ""))[:300],
            "notes": notes,
        })

    out.sort(key=lambda x: (-x["confidence"]["estimate"], x["id"]))
    return out


def collect_limitations(evidence: list[dict[str, Any]], route: list[str]) -> list[str]:
    seen: dict[str, None] = {}
    for e in evidence:
        for lim in e.get("limitations", []) or []:
            seen[lim] = None
    if "logs" not in route:
        seen["Logs were not searched for this question"] = None
    if "database" not in route:
        seen["No application database was queried"] = None
    return list(seen)


def evidence_for_prompt(evidence: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [compact(e) for e in evidence]
