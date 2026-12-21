import { describe, expect, it } from 'vitest';
import { weakSecrets } from '../src/config/secrets.js';

const strong = (n: number) => `k${n}`.padEnd(40, 'x') + n;
const good = {
  JWT_ACCESS_SECRET: strong(1),
  JWT_REFRESH_SECRET: strong(2),
  JWT_AGENT_SECRET: strong(3),
  INTERNAL_API_SECRET: strong(4),
};

describe('weakSecrets', () => {
  it('accepts strong distinct secrets', () => expect(weakSecrets(good)).toEqual([]));
  it('rejects the shipped dev placeholders', () => {
    const out = weakSecrets({ ...good, JWT_ACCESS_SECRET: 'dev-access-secret-change-me-and-make-it-long' });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/placeholder/);
  });
  it('rejects short, missing and reused secrets', () => {
    expect(weakSecrets({ ...good, JWT_AGENT_SECRET: 'short' })[0]).toMatch(/shorter/);
    expect(weakSecrets({ ...good, INTERNAL_API_SECRET: undefined })[0]).toMatch(/INTERNAL_API_SECRET/);
    expect(weakSecrets({ ...good, JWT_REFRESH_SECRET: good.JWT_ACCESS_SECRET })[0]).toMatch(/same value/);
  });
});
