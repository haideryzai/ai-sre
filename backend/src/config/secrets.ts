/**
 * Refuse to run in production with placeholder or short signing secrets.
 * Pure so it can be unit-tested; env.ts calls it and exits on a non-empty result.
 */
export const SECRET_KEYS = [
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'JWT_AGENT_SECRET',
  'INTERNAL_API_SECRET',
] as const;

export const MIN_SECRET_LENGTH = 32;

const PLACEHOLDER = /change-?me|^dev-|example|placeholder|^secret$|^password$/i;

export function weakSecrets(values: Record<string, string | undefined>): string[] {
  const weak: string[] = [];
  const seen = new Map<string, string>();
  for (const key of SECRET_KEYS) {
    const v = values[key] ?? '';
    if (v.length < MIN_SECRET_LENGTH) weak.push(`${key}: shorter than ${MIN_SECRET_LENGTH} characters`);
    else if (PLACEHOLDER.test(v)) weak.push(`${key}: looks like a placeholder`);
    else if (seen.has(v)) weak.push(`${key}: same value as ${seen.get(v)}`);
    seen.set(v, key);
  }
  return weak;
}
