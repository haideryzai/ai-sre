import asyncio

import pytest

from app.tools import loki, prometheus
from app.tools.scope import ScopeError, scope_logql, scope_promql

ID = "11111111-2222-3333-4444-555555555555"
S = f'server_id="{ID}"'


@pytest.mark.parametrize(
    "query,expected",
    [
        ("up", f"up{{{S}}}"),
        ('up{job="api"}', f'up{{{S},job="api"}}'),
        ("a / b", f"a{{{S}}} / b{{{S}}}"),
        (
            "sum by (instance, mode) (rate(node_cpu_seconds_total[5m]))",
            f"sum by (instance, mode) (rate(node_cpu_seconds_total{{{S}}}[5m]))",
        ),
        (
            "sum(a) by (job) / on (job) group_left b offset 5m",
            f"sum(a{{{S}}}) by (job) / on (job) group_left b{{{S}}} offset 5m",
        ),
        ('{job="api"}', f'{{{S},job="api"}}'),
        (
            'label_replace(up, "x", "{y}", "a", ".*")',
            f'label_replace(up{{{S}}}, "x", "{{y}}", "a", ".*")',
        ),
    ],
)
def test_promql_scoping_matches_backend_vectors(query, expected):
    assert scope_promql(query, ID) == expected


@pytest.mark.parametrize(
    "query",
    [
        'up{server_id="other"}',
        'up{server_id=~".+"}',
        'up{org_id="x"}',
        '{__name__=~".+"}',
        'up or up{server_id=~".+"}',
        'up{job="a',
    ],
)
def test_promql_rejects_scope_escapes(query):
    with pytest.raises(ScopeError):
        scope_promql(query, ID)


def test_rejects_bad_server_ids():
    for bad in ("unknown", 'x" or 1', ""):
        with pytest.raises(ScopeError):
            scope_promql("up", bad)
        with pytest.raises(ScopeError):
            scope_logql('{a="1"}', bad)


def test_every_monitoring_query_is_fully_scoped():
    from app.graph.nodes import MONITORING_QUERIES

    for name, q in MONITORING_QUERIES.items():
        scoped = scope_promql(q, ID)
        # every node_* selector carries the matcher — the old code missed memory and disk
        assert scoped.count(S) == q.count("node_"), name
    assert "node_memory_MemAvailable_bytes{" in scope_promql(MONITORING_QUERIES["memory"], ID)


def test_logql_scoping():
    assert scope_logql('{job="nginx"} |= "error"', ID) == f'{{{S},job="nginx"}} |= "error"'
    assert scope_logql('rate({a="1"}[5m]) / rate({b="2"}[5m])', ID) == (
        f'rate({{{S},a="1"}}[5m]) / rate({{{S},b="2"}}[5m])'
    )
    assert scope_logql('{a="1"} |= "{x}"', ID) == f'{{{S},a="1"}} |= "{{x}}"'
    for bad in ('{server_id="o"}', '{a="1"} or {server_id=~".+"}', "rate(x[5m])"):
        with pytest.raises(ScopeError):
            scope_logql(bad, ID)


class _FakeClient:
    sent: list = []

    def __init__(self, *a, **k):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get(self, url, params=None):
        _FakeClient.sent.append(params["query"])

        class R:
            def raise_for_status(self):
                pass

            def json(self):
                return {"data": {"result": []}}

        return R()


def test_query_metrics_sends_only_scoped_queries(monkeypatch):
    _FakeClient.sent = []
    monkeypatch.setattr(prometheus.httpx, "AsyncClient", _FakeClient)
    out = asyncio.run(prometheus.query_metrics(ID, "node_memory_MemAvailable_bytes"))
    assert out["ok"] and out["query"] == f"node_memory_MemAvailable_bytes{{{S}}}"
    assert _FakeClient.sent == [out["query"]]


def test_query_metrics_refuses_unscopable_queries_without_calling_prometheus(monkeypatch):
    _FakeClient.sent = []
    monkeypatch.setattr(prometheus.httpx, "AsyncClient", _FakeClient)
    for server, q in ((ID, 'up{server_id=~".+"}'), ("unknown", "up")):
        out = asyncio.run(prometheus.query_metrics(server, q))
        assert out["ok"] is False and "refused" in out["error"]
    assert _FakeClient.sent == []


def test_query_logs_refuses_cross_server_selector(monkeypatch):
    _FakeClient.sent = []
    monkeypatch.setattr(loki.httpx, "AsyncClient", _FakeClient)
    out = asyncio.run(loki.query_logs(ID, '{server_id=~".+"}'))
    assert out["ok"] is False and _FakeClient.sent == []
