import { Router } from 'express';
import { z } from 'zod';
import { db } from '../config/db.js';
import { asyncHandler } from '../lib/http.js';
import { requireAuth } from '../middleware/authn.js';
import { requirePermission } from '../middleware/authz.js';
import { forbidden } from '../lib/errors.js';

export const orgsRouter = Router();

// Path-scoped on purpose: this router is mounted at '/', so an unscoped
// router.use() would authenticate every request that reaches it — including
// the agent and internal routes mounted elsewhere.
orgsRouter.use('/orgs', requireAuth);

orgsRouter.get(
  '/orgs/:id/members',
  requirePermission('members:read'),
  asyncHandler(async (req, res) => {
    if (req.params.id !== req.auth!.orgId) throw forbidden('Cross-org access denied');
    const members = await db
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select(['users.id', 'users.email', 'memberships.role', 'memberships.created_at'])
      .where('memberships.org_id', '=', req.params.id)
      .execute();
    res.json(members);
  }),
);

const inviteSchema = z.object({ email: z.string().email(), role: z.enum(['admin', 'engineer', 'viewer']) });

// MVP: invite = create membership for an existing user by email (full invite
// email flow is phase 4). Returns 202 if the user does not exist yet.
orgsRouter.post(
  '/orgs/:id/invites',
  requirePermission('members:write'),
  asyncHandler(async (req, res) => {
    if (req.params.id !== req.auth!.orgId) throw forbidden('Cross-org access denied');
    const { email, role } = inviteSchema.parse(req.body);
    const user = await db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst();
    if (!user) {
      res.status(202).json({ status: 'pending', message: 'User must register first (MVP)' });
      return;
    }
    await db
      .insertInto('memberships')
      .values({ org_id: req.params.id, user_id: user.id, role })
      .onConflict((oc) => oc.columns(['org_id', 'user_id']).doUpdateSet({ role }))
      .execute();
    res.status(201).json({ status: 'added', user_id: user.id, role });
  }),
);
