import json

import pytest

from app.graph.nodes import _parse_proposal

SERVER = "11111111-2222-3333-4444-555555555555"


def raw(**kw):
    return json.dumps({"action": "restart_container", "target": {"container": "api"},
                       "confidence": 0.8, "rationale": "OOM kills", **kw})


def test_valid_proposal_is_pinned_to_the_investigated_server():
    p = _parse_proposal(raw(target={"container": "api", "server_id": "someone-elses"}), SERVER)
    assert p["target"]["server_id"] == SERVER
    assert p["action"] == "restart_container"


@pytest.mark.parametrize("action", ["shell", "rm -rf /", "get_processes", "none", "", None, 7])
def test_non_mutating_or_unknown_actions_are_dropped(action):
    assert _parse_proposal(raw(action=action), SERVER) is None


@pytest.mark.parametrize("text", ["", "no json here", "{broken", "[1,2]", "null"])
def test_garbage_is_dropped(text):
    assert _parse_proposal(text, SERVER) is None


def test_confidence_is_clamped_and_defaulted():
    assert _parse_proposal(raw(confidence=9), SERVER)["confidence"] == 1.0
    assert _parse_proposal(raw(confidence=-3), SERVER)["confidence"] == 0.0
    assert _parse_proposal(raw(confidence="high"), SERVER)["confidence"] == 0.5


def test_rationale_is_bounded():
    assert len(_parse_proposal(raw(rationale="x" * 5000), SERVER)["rationale"]) == 1000
