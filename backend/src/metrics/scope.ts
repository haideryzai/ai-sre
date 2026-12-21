import { badRequest } from '../lib/errors.js';

/**
 * Tenant scoping for PromQL / LogQL proxied from users.
 *
 * Every vector selector in the query — including bare metric names such as
 * `up` — gets a `server_id="<id>"` matcher. Queries that try to name the
 * scoping labels themselves, or that select by `__name__`, are rejected rather
 * than rewritten, so a user can never widen a query beyond the server they were
 * authorised for. Anything this tokenizer cannot confidently scope is rejected.
 */

const FORBIDDEN_LABELS = new Set(['server_id', 'org_id', '__name__']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Identifiers that are grammar, not metric names.
const KEYWORDS = new Set([
  'by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'bool', 'offset',
  'and', 'or', 'unless', 'atan2', 'inf', 'nan',
]);
const GROUPING = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right']);
const AGGREGATORS = new Set([
  'sum', 'min', 'max', 'avg', 'group', 'stddev', 'stdvar', 'count', 'count_values',
  'bottomk', 'topk', 'quantile', 'limitk', 'limit_ratio',
]);

const isIdentStart = (c: string) => /[A-Za-z_:]/.test(c);
const isIdentPart = (c: string) => /[A-Za-z0-9_:]/.test(c);

function readString(q: string, i: number): number {
  const quote = q[i]!;
  let j = i + 1;
  while (j < q.length) {
    if (quote !== '`' && q[j] === '\\') j += 2;
    else if (q[j] === quote) return j + 1;
    else j += 1;
  }
  throw badRequest('Unterminated string in query');
}

/** Index just past the `}` that closes the matcher block opening at `open`. */
function matcherEnd(q: string, open: number): number {
  let j = open + 1;
  while (j < q.length) {
    const c = q[j]!;
    if (c === '"' || c === "'" || c === '`') j = readString(q, j);
    else if (c === '}') return j + 1;
    else if (c === '{') throw badRequest('Nested { in label matchers');
    else j += 1;
  }
  throw badRequest('Unterminated { in query');
}

/** Validate a matcher list and return it verbatim (without braces). */
function checkMatchers(body: string): string {
  let j = 0;
  const n = body.length;
  const skip = () => {
    while (j < n && /[\s,]/.test(body[j]!)) j += 1;
  };
  skip();
  while (j < n) {
    if (!isIdentStart(body[j]!)) throw badRequest('Unsupported label matcher');
    const start = j;
    while (j < n && isIdentPart(body[j]!)) j += 1;
    const label = body.slice(start, j);
    if (FORBIDDEN_LABELS.has(label)) throw badRequest(`Label '${label}' may not be used in queries`);
    while (j < n && /\s/.test(body[j]!)) j += 1;
    const op = /^(=~|!~|!=|=)/.exec(body.slice(j));
    if (!op) throw badRequest('Unsupported label matcher');
    j += op[0].length;
    while (j < n && /\s/.test(body[j]!)) j += 1;
    if (!'"\'`'.includes(body[j] ?? '')) throw badRequest('Label matcher needs a quoted value');
    j = readString(body, j);
    skip();
  }
  return body.trim().replace(/,\s*$/, '');
}

function scopedBlock(existing: string, serverId: string): string {
  const rest = checkMatchers(existing);
  return `{server_id="${serverId}"${rest ? `,${rest}` : ''}}`;
}

function assertServerId(serverId: string) {
  if (!UUID.test(serverId)) throw badRequest('Invalid server id');
}

export function scopePromQL(query: string, serverId: string): string {
  assertServerId(serverId);
  const q = query;
  let out = '';
  let i = 0;
  while (i < q.length) {
    const c = q[i]!;
    if (/\s/.test(c)) {
      out += c;
      i += 1;
    } else if (c === '#') {
      while (i < q.length && q[i] !== '\n') i += 1;
    } else if (c === '"' || c === "'" || c === '`') {
      const end = readString(q, i);
      out += q.slice(i, end);
      i = end;
    } else if (c === '[') {
      const end = q.indexOf(']', i);
      if (end === -1) throw badRequest('Unterminated [ in query');
      out += q.slice(i, end + 1);
      i = end + 1;
    } else if (c === '{') {
      const end = matcherEnd(q, i);
      out += scopedBlock(q.slice(i + 1, end - 1), serverId);
      i = end;
    } else if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < q.length && /[0-9A-Za-z_.]/.test(q[j]!)) j += 1;
      out += q.slice(i, j);
      i = j;
    } else if (isIdentStart(c)) {
      let j = i;
      while (j < q.length && isIdentPart(q[j]!)) j += 1;
      const word = q.slice(i, j);
      const lower = word.toLowerCase();
      let k = j;
      while (k < q.length && /\s/.test(q[k]!)) k += 1;
      const next = q[k];
      const nextWord = /^[A-Za-z_]+/.exec(q.slice(k))?.[0]?.toLowerCase();

      if (GROUPING.has(lower)) {
        // `by (a, b)` etc. is a bare label list, not selectors: copy verbatim.
        out += word;
        i = j;
        if (next === '(') {
          const close = q.indexOf(')', k);
          if (close === -1) throw badRequest('Unterminated ( in query');
          out += q.slice(j, close + 1);
          i = close + 1;
        }
      } else if (AGGREGATORS.has(lower) && nextWord && GROUPING.has(nextWord)) {
        out += word;
        i = j;
      } else if (next === '(') {
        out += word; // function or aggregation call
        i = j;
      } else if (KEYWORDS.has(lower)) {
        out += word;
        i = j;
      } else {
        // A metric name. Scope it, merging any matcher block that follows.
        if (next === '{') {
          const end = matcherEnd(q, k);
          out += word + scopedBlock(q.slice(k + 1, end - 1), serverId);
          i = end;
        } else {
          out += `${word}{server_id="${serverId}"}`;
          i = j;
        }
      }
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

export function scopeLogQL(query: string, serverId: string): string {
  assertServerId(serverId);
  const q = query;
  let out = '';
  let i = 0;
  let selectors = 0;
  while (i < q.length) {
    const c = q[i]!;
    if (c === '"' || c === "'" || c === '`') {
      const end = readString(q, i);
      out += q.slice(i, end);
      i = end;
    } else if (c === '#') {
      while (i < q.length && q[i] !== '\n') i += 1;
    } else if (c === '{') {
      const end = matcherEnd(q, i);
      out += scopedBlock(q.slice(i + 1, end - 1), serverId);
      selectors += 1;
      i = end;
    } else {
      out += c;
      i += 1;
    }
  }
  if (selectors === 0) throw badRequest('LogQL query needs a stream selector');
  return out;
}
