import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import type { Role } from '@aiops/shared';

export interface AccessClaims {
  sub: string; // user id
  org_id: string;
  role: Role;
  typ: 'access';
}

export interface AgentClaims {
  sub: string; // server id
  client_id: string;
  org_id: string;
  typ: 'agent';
}

export function signAccess(claims: Omit<AccessClaims, 'typ'>): string {
  return jwt.sign({ ...claims, typ: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_TTL,
  });
}

export function verifyAccess(token: string): AccessClaims {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessClaims;
  if (decoded.typ !== 'access') throw new Error('wrong token type');
  return decoded;
}

export function signAgent(claims: Omit<AgentClaims, 'typ'>): string {
  return jwt.sign({ ...claims, typ: 'agent' }, env.JWT_AGENT_SECRET, {
    expiresIn: env.JWT_AGENT_TTL,
  });
}

export function verifyAgent(token: string): AgentClaims {
  const decoded = jwt.verify(token, env.JWT_AGENT_SECRET) as AgentClaims;
  if (decoded.typ !== 'agent') throw new Error('wrong token type');
  return decoded;
}

// Opaque refresh token: random string stored hashed; rotated on each use.
export function newRefreshToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
