"""Tenant/server scoping for PromQL and LogQL — Python twin of
backend/src/metrics/scope.ts. Keep the two in step (same test vectors).

Every vector selector, including bare metric names such as `up`, gets a
`server_id="<id>"` matcher. A query that names `server_id`, `org_id` or
`__name__` itself is rejected, never rewritten, and anything that cannot be
scoped with confidence is rejected too.
"""
from __future__ import annotations

import re

FORBIDDEN_LABELS = {"server_id", "org_id", "__name__"}
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
_KEYWORDS = {
    "by", "without", "on", "ignoring", "group_left", "group_right", "bool", "offset",
    "and", "or", "unless", "atan2", "inf", "nan",
}
_GROUPING = {"by", "without", "on", "ignoring", "group_left", "group_right"}
_AGGREGATORS = {
    "sum", "min", "max", "avg", "group", "stddev", "stdvar", "count", "count_values",
    "bottomk", "topk", "quantile", "limitk", "limit_ratio",
}
_IDENT_START = re.compile(r"[A-Za-z_:]")
_IDENT_PART = re.compile(r"[A-Za-z0-9_:]")
_OP = re.compile(r"(=~|!~|!=|=)")


class ScopeError(ValueError):
    """The query cannot be safely scoped to one server."""


def _read_string(q: str, i: int) -> int:
    quote = q[i]
    j = i + 1
    while j < len(q):
        if quote != "`" and q[j] == "\\":
            j += 2
        elif q[j] == quote:
            return j + 1
        else:
            j += 1
    raise ScopeError("Unterminated string in query")


def _matcher_end(q: str, open_: int) -> int:
    j = open_ + 1
    while j < len(q):
        c = q[j]
        if c in "\"'`":
            j = _read_string(q, j)
        elif c == "}":
            return j + 1
        elif c == "{":
            raise ScopeError("Nested { in label matchers")
        else:
            j += 1
    raise ScopeError("Unterminated { in query")


def _check_matchers(body: str) -> str:
    j, n = 0, len(body)

    def skip() -> None:
        nonlocal j
        while j < n and (body[j].isspace() or body[j] == ","):
            j += 1

    skip()
    while j < n:
        if not _IDENT_START.match(body[j]):
            raise ScopeError("Unsupported label matcher")
        start = j
        while j < n and _IDENT_PART.match(body[j]):
            j += 1
        label = body[start:j]
        if label in FORBIDDEN_LABELS:
            raise ScopeError(f"Label '{label}' may not be used in queries")
        while j < n and body[j].isspace():
            j += 1
        op = _OP.match(body[j:])
        if not op:
            raise ScopeError("Unsupported label matcher")
        j += len(op.group(0))
        while j < n and body[j].isspace():
            j += 1
        if j >= n or body[j] not in "\"'`":
            raise ScopeError("Label matcher needs a quoted value")
        j = _read_string(body, j)
        skip()
    return re.sub(r",\s*$", "", body.strip())


def _block(existing: str, server_id: str) -> str:
    rest = _check_matchers(existing)
    return '{server_id="%s"%s}' % (server_id, "," + rest if rest else "")


def _assert_id(server_id: str) -> None:
    if not _UUID.match(server_id):
        raise ScopeError("Invalid server id")


def scope_promql(query: str, server_id: str) -> str:
    _assert_id(server_id)
    q, out, i = query, [], 0
    while i < len(q):
        c = q[i]
        if c.isspace():
            out.append(c)
            i += 1
        elif c == "#":
            while i < len(q) and q[i] != "\n":
                i += 1
        elif c in "\"'`":
            end = _read_string(q, i)
            out.append(q[i:end])
            i = end
        elif c == "[":
            end = q.find("]", i)
            if end == -1:
                raise ScopeError("Unterminated [ in query")
            out.append(q[i : end + 1])
            i = end + 1
        elif c == "{":
            end = _matcher_end(q, i)
            out.append(_block(q[i + 1 : end - 1], server_id))
            i = end
        elif c.isdigit() or c == ".":
            j = i
            while j < len(q) and re.match(r"[0-9A-Za-z_.]", q[j]):
                j += 1
            out.append(q[i:j])
            i = j
        elif _IDENT_START.match(c):
            j = i
            while j < len(q) and _IDENT_PART.match(q[j]):
                j += 1
            word = q[i:j]
            lower = word.lower()
            k = j
            while k < len(q) and q[k].isspace():
                k += 1
            nxt = q[k] if k < len(q) else ""
            m = re.match(r"[A-Za-z_]+", q[k:])
            next_word = m.group(0).lower() if m else None

            if lower in _GROUPING:
                out.append(word)
                i = j
                if nxt == "(":
                    close = q.find(")", k)
                    if close == -1:
                        raise ScopeError("Unterminated ( in query")
                    out.append(q[j : close + 1])
                    i = close + 1
            elif lower in _AGGREGATORS and next_word in _GROUPING:
                out.append(word)
                i = j
            elif nxt == "(" or lower in _KEYWORDS:
                out.append(word)
                i = j
            elif nxt == "{":
                end = _matcher_end(q, k)
                out.append(word + _block(q[k + 1 : end - 1], server_id))
                i = end
            else:
                out.append('%s{server_id="%s"}' % (word, server_id))
                i = j
        else:
            out.append(c)
            i += 1
    return "".join(out)


def scope_logql(query: str, server_id: str) -> str:
    _assert_id(server_id)
    q, out, i, selectors = query, [], 0, 0
    while i < len(q):
        c = q[i]
        if c in "\"'`":
            end = _read_string(q, i)
            out.append(q[i:end])
            i = end
        elif c == "#":
            while i < len(q) and q[i] != "\n":
                i += 1
        elif c == "{":
            end = _matcher_end(q, i)
            out.append(_block(q[i + 1 : end - 1], server_id))
            selectors += 1
            i = end
        else:
            out.append(c)
            i += 1
    if selectors == 0:
        raise ScopeError("LogQL query needs a stream selector")
    return "".join(out)
