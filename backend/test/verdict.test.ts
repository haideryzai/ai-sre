import { describe, expect, it } from 'vitest';
import { computeVerdict, type Snapshot } from '../src/actions/verdict.js';

const snap = (cpu: number | null, memory: number | null, disk: number | null, up: number | null = 1): Snapshot => ({
  taken_at: 'now',
  metrics: { cpu, memory, disk },
  agent_up: up,
  errors: [],
});

describe('computeVerdict', () => {
  it('resolved: the abnormal metric returns below the warning threshold', () => {
    const r = computeVerdict(snap(95, 20, 30), snap(12, 21, 30));
    expect(r.verdict).toBe('resolved');
    expect(r.summary).toMatch(/cpu/);
  });
  it('improved: lower, but still abnormal', () => {
    expect(computeVerdict(snap(95, 20, 30), snap(80, 20, 30)).verdict).toBe('improved');
  });
  it('unchanged: within noise', () => {
    expect(computeVerdict(snap(92, 20, 30), snap(90, 20, 30)).verdict).toBe('unchanged');
  });
  it('worse: the abnormal metric rose materially', () => {
    expect(computeVerdict(snap(75, 20, 30), snap(90, 20, 30)).verdict).toBe('worse');
  });
  it('worse: a healthy metric crossed the threshold', () => {
    expect(computeVerdict(snap(95, 20, 30), snap(10, 85, 30)).verdict).toBe('worse');
  });
  it('inconclusive: nothing was abnormal, so there is nothing to confirm', () => {
    const r = computeVerdict(snap(10, 20, 30), snap(11, 20, 30));
    expect(r.verdict).toBe('inconclusive');
    expect(r.summary).toMatch(/cannot show whether it helped/);
  });
  it('unavailable: the server stopped reporting — never "resolved"', () => {
    expect(computeVerdict(snap(95, 20, 30), snap(null, null, null, 0)).verdict).toBe('unavailable');
    expect(computeVerdict(snap(95, 20, 30), snap(1, 1, 1, null)).verdict).toBe('unavailable');
  });
  it('unavailable: no metric readable afterwards even though the agent is up', () => {
    expect(computeVerdict(snap(95, 20, 30), snap(null, null, null, 1)).verdict).toBe('unavailable');
  });
  it('an abnormal metric that cannot be re-read is not counted as resolved', () => {
    const r = computeVerdict(snap(95, 20, 30), snap(null, 20, 30));
    expect(r.verdict).not.toBe('resolved');
  });
  it('a missing "before" reading never produces resolved', () => {
    expect(computeVerdict(snap(null, null, null), snap(10, 10, 10)).verdict).toBe('inconclusive');
  });
  it('multiple abnormal metrics: all must recover to be resolved', () => {
    expect(computeVerdict(snap(95, 90, 30), snap(10, 88, 30)).verdict).toBe('improved');
    expect(computeVerdict(snap(95, 90, 30), snap(10, 20, 30)).verdict).toBe('resolved');
  });
});
