import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { badRequest, conflict, unauthorized } from '../lib/errors.js';
import { hashPassword, verifyPassword } from './password.js';
import { signAccess, newRefreshToken, hashToken } from './jwt.js';
import { writeAudit } from '../audit/service.js';
import { mirrorLocalServersForOrg } from '../servers/service.js';
import type { Role } from '@aiops/shared';

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  user: { id: string; email: string };
  org: { id: string; role: Role };
}

async function issueTokens(
  user: { id: string; email: string },
  org: { id: string; role: Role },
): Promise<TokenPair> {
  const access_token = signAccess({ sub: user.id, org_id: org.id, role: org.role });
  const { token: refresh_token, hash } = newRefreshToken();
  await db
    .insertInto('refresh_tokens')
    .values({
      user_id: user.id,
      token_hash: hash,
      expires_at: new Date(Date.now() + env.JWT_REFRESH_TTL * 1000),
    })
    .execute();
  return { access_token, refresh_token, user, org };
}

/** Bootstrap: create an organization with its first owner user. */
export async function register(input: {
  email: string;
  password: string;
  orgName: string;
}): Promise<TokenPair> {
  const existing = await db
    .selectFrom('users')
    .select('id')
    .where('email', '=', input.email)
    .executeTakeFirst();
  if (existing) throw conflict('Email already registered');

  return db.transaction().execute(async (tx) => {
    const org = await tx
      .insertInto('organizations')
      .values({ name: input.orgName })
      .returning(['id'])
      .executeTakeFirstOrThrow();
    const user = await tx
      .insertInto('users')
      .values({ email: input.email, password_hash: await hashPassword(input.password) })
      .returning(['id', 'email'])
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('memberships')
      .values({ org_id: org.id, user_id: user.id, role: 'owner' })
      .execute();

    // Self-hosted installs expose the box they run on to every org, so a new
    // sign-up sees the already-connected local agent instead of an empty list.
    await mirrorLocalServersForOrg(tx, org.id);

    const access_token = signAccess({ sub: user.id, org_id: org.id, role: 'owner' });
    const { token: refresh_token, hash } = newRefreshToken();
    await tx
      .insertInto('refresh_tokens')
      .values({
        user_id: user.id,
        token_hash: hash,
        expires_at: new Date(Date.now() + env.JWT_REFRESH_TTL * 1000),
      })
      .execute();

    await writeAudit(
      {
        org_id: org.id,
        actor_type: 'user',
        actor_id: user.id,
        action: 'org.created',
        target: { org_id: org.id },
      },
      tx,
    );

    return {
      access_token,
      refresh_token,
      user: { id: user.id, email: user.email },
      org: { id: org.id, role: 'owner' as Role },
    };
  });
}

export async function login(email: string, password: string): Promise<TokenPair> {
  const user = await db
    .selectFrom('users')
    .select(['id', 'email', 'password_hash'])
    .where('email', '=', email)
    .executeTakeFirst();
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    throw unauthorized('Invalid credentials');
  }
  // Pick the user's first membership as the active org for MVP.
  const membership = await db
    .selectFrom('memberships')
    .select(['org_id', 'role'])
    .where('user_id', '=', user.id)
    .orderBy('created_at', 'asc')
    .executeTakeFirst();
  if (!membership) throw unauthorized('No organization for user');

  const pair = await issueTokens(
    { id: user.id, email: user.email },
    { id: membership.org_id, role: membership.role },
  );
  await writeAudit({
    org_id: membership.org_id,
    actor_type: 'user',
    actor_id: user.id,
    action: 'auth.login',
    target: {},
  });
  return pair;
}

/** Rotate a refresh token: revoke the presented one, issue a fresh pair. */
export async function refresh(refreshToken: string): Promise<TokenPair> {
  const hash = hashToken(refreshToken);
  const row = await db
    .selectFrom('refresh_tokens')
    .selectAll()
    .where('token_hash', '=', hash)
    .executeTakeFirst();
  if (!row || row.revoked_at || new Date(row.expires_at) < new Date()) {
    throw unauthorized('Invalid refresh token');
  }
  const user = await db
    .selectFrom('users')
    .select(['id', 'email'])
    .where('id', '=', row.user_id)
    .executeTakeFirstOrThrow();
  const membership = await db
    .selectFrom('memberships')
    .select(['org_id', 'role'])
    .where('user_id', '=', user.id)
    .orderBy('created_at', 'asc')
    .executeTakeFirst();
  if (!membership) throw unauthorized('No organization for user');

  await db
    .updateTable('refresh_tokens')
    .set({ revoked_at: new Date() })
    .where('id', '=', row.id)
    .execute();

  return issueTokens(user, { id: membership.org_id, role: membership.role });
}

export async function me(userId: string, orgId: string) {
  const user = await db
    .selectFrom('users')
    .select(['id', 'email', 'created_at'])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user) throw badRequest('User not found');
  const memberships = await db
    .selectFrom('memberships')
    .innerJoin('organizations', 'organizations.id', 'memberships.org_id')
    .select(['organizations.id as org_id', 'organizations.name as org_name', 'memberships.role'])
    .where('memberships.user_id', '=', userId)
    .execute();
  return { ...user, active_org_id: orgId, memberships };
}
