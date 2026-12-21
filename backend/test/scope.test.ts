import { describe, expect, it } from 'vitest';
import { scopePromQL, scopeLogQL } from '../src/metrics/scope.js';

const ID = '11111111-2222-3333-4444-555555555555';
const S = `server_id="${ID}"`;

describe('scopePromQL', () => {
  it('scopes a bare metric name', () => {
    expect(scopePromQL('up', ID)).toBe(`up{${S}}`);
  });
  it('merges with an existing matcher block', () => {
    expect(scopePromQL('up{job="api"}', ID)).toBe(`up{${S},job="api"}`);
  });
  it('scopes every selector in a binary expression', () => {
    expect(scopePromQL('a / b', ID)).toBe(`a{${S}} / b{${S}}`);
  });
  it('scopes inside functions, ranges and aggregations', () => {
    expect(scopePromQL('sum by (instance, mode) (rate(node_cpu_seconds_total[5m]))', ID)).toBe(
      `sum by (instance, mode) (rate(node_cpu_seconds_total{${S}}[5m]))`,
    );
  });
  it('does not treat grouping labels or keywords as metrics', () => {
    const out = scopePromQL('sum(a) by (job) / on (job) group_left b offset 5m', ID);
    expect(out).toBe(`sum(a{${S}}) by (job) / on (job) group_left b{${S}} offset 5m`);
  });
  it('scopes a selector with no metric name', () => {
    expect(scopePromQL('{job="api"}', ID)).toBe(`{${S},job="api"}`);
  });
  it('ignores braces and names inside strings', () => {
    expect(scopePromQL('label_replace(up, "x", "{y}", "a", ".*")', ID)).toBe(
      `label_replace(up{${S}}, "x", "{y}", "a", ".*")`,
    );
  });
  it.each([
    'up{server_id="other"}',
    'up{server_id=~".+"}',
    'up{org_id="x"}',
    '{__name__=~".+"}',
    'up{ server_id != "" }',
  ])('rejects queries naming scoping labels: %s', (q) => {
    expect(() => scopePromQL(q, ID)).toThrow();
  });
  it('rejects the old bypass of mentioning server_id anywhere', () => {
    expect(() => scopePromQL('up or up{server_id=~".+"}', ID)).toThrow();
  });
  it('rejects unterminated input and bad server ids', () => {
    expect(() => scopePromQL('up{job="a', ID)).toThrow();
    expect(() => scopePromQL('up', 'x" or 1')).toThrow();
  });
});

describe('scopeLogQL', () => {
  it('adds the matcher to a stream selector', () => {
    expect(scopeLogQL('{job="nginx"} |= "error"', ID)).toBe(`{${S},job="nginx"} |= "error"`);
  });
  it('scopes every selector in a metric query', () => {
    expect(scopeLogQL('rate({a="1"}[5m]) / rate({b="2"}[5m])', ID)).toBe(
      `rate({${S},a="1"}[5m]) / rate({${S},b="2"}[5m])`,
    );
  });
  it('leaves braces inside line filters alone', () => {
    expect(scopeLogQL('{a="1"} |= "{x}"', ID)).toBe(`{${S},a="1"} |= "{x}"`);
  });
  it('rejects scoping labels and missing selectors', () => {
    expect(() => scopeLogQL('{server_id="other"}', ID)).toThrow();
    expect(() => scopeLogQL('{a="1"} or {server_id=~".+"}', ID)).toThrow();
    expect(() => scopeLogQL('rate(x[5m])', ID)).toThrow();
  });
});
