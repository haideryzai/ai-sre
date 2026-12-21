from app.evidence import evidence_item, observe_metric
from app.hypotheses import collect_limitations, parse_hypotheses, score_hypotheses

SID = "11111111-2222-3333-4444-555555555555"


def ev(eid, signal, **kw):
    return evidence_item(eid, "prometheus", SID, f"obs {eid}", signal, **kw)


EVIDENCE = [ev("E1", "elevated"), ev("E2", "normal"), ev("E3", "info"), ev("E4", "unavailable")]


def h(**kw):
    base = {"statement": "something", "kind": "problem", "supporting": [], "contradicting": []}
    return {**base, **kw}


def test_unsupported_when_nothing_cited():
    [out] = score_hypotheses([h()], EVIDENCE)
    assert out["confidence"]["label"] == "unsupported"
    assert out["confidence"]["estimate"] == 0.0


def test_citing_nonexistent_evidence_is_dropped_not_trusted():
    [out] = score_hypotheses([h(supporting=["E99"])], EVIDENCE)
    assert out["supporting"] == []
    assert out["confidence"]["label"] == "unsupported"
    assert any("E99" in n for n in out["notes"])


def test_normal_evidence_cannot_support_a_problem():
    [out] = score_hypotheses([h(supporting=["E2"])], EVIDENCE)
    assert out["supporting"] == [] and out["confidence"]["label"] == "unsupported"
    assert any("does not count" in n for n in out["notes"])


def test_confidence_rises_with_elevated_evidence_and_falls_with_contradiction():
    strong = ev("E5", "elevated")
    pool = EVIDENCE + [strong]
    [two] = score_hypotheses([h(supporting=["E1", "E5"])], pool)
    [one] = score_hypotheses([h(supporting=["E1"])], pool)
    [contra] = score_hypotheses([h(supporting=["E1"], contradicting=["E2"])], pool)
    assert two["confidence"]["label"] == "high"
    assert one["confidence"]["label"] == "medium"
    assert contra["confidence"]["estimate"] < one["confidence"]["estimate"]


def test_healthy_hypothesis_is_supported_by_normal_evidence():
    [out] = score_hypotheses([h(kind="healthy", supporting=["E2"])], EVIDENCE)
    assert out["confidence"]["label"] == "medium"


def test_ranking_and_cap_and_label_text():
    proposed = [h(statement=f"s{i}", supporting=["E1"] if i == 3 else []) for i in range(6)]
    out = score_hypotheses(proposed, EVIDENCE)
    assert len(out) == 4
    assert out[0]["statement"] == "s3"
    assert "not a calibrated probability" in out[0]["confidence"]["basis"].lower()


def test_parse_is_tolerant_of_junk():
    assert parse_hypotheses("") == []
    assert parse_hypotheses("nope") == []
    assert parse_hypotheses('{"hypotheses": "x"}') == []
    assert parse_hypotheses('text {"hypotheses":[{"statement":"a"}, 5]} tail') == [{"statement": "a"}]


def test_limitations_include_unsearched_sources():
    lims = collect_limitations([ev("E1", "normal", limitations=["x"])], ["monitoring"])
    assert "x" in lims and any("Logs were not searched" in l for l in lims)


def test_failed_query_becomes_unavailable_not_zero():
    obs, signal, lims = observe_metric("cpu", {"ok": False, "error": "boom"})
    assert signal == "unavailable" and "boom" in obs and lims
    obs, signal, _ = observe_metric("memory", {"ok": True, "result": []})
    assert signal == "unavailable"
