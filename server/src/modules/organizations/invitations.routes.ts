import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { validateBody } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { actorFromRequest } from '../../lib/actor';
import { requireOrgPermission } from './org.middleware';
import * as invitations from './invitations.service';

const orgRole = z.enum(['ORG_OWNER', 'ORG_ADMIN', 'COMMITTEE_CHAIR', 'COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR']);

/** /api/orgs/:orgId/invitations (mounted after resolveOrganization and requireActiveOrganization). */
export const orgInvitationsRouter = Router();
const manageMembers = requireOrgPermission('org.members.manage', 'committee.manage');

orgInvitationsRouter.get('/', manageMembers, asyncHandler(async (req, res) => {
  res.json(await invitations.listInvitations(req.organization!.id));
}));
orgInvitationsRouter.post('/', manageMembers, validateBody(z.object({ email: z.string().trim().email(), role: orgRole }).strict()), asyncHandler(async (req, res) => {
  const invitation = await invitations.createInvitation(req.organization!, req.body as { email: string; role: z.infer<typeof orgRole> }, req.membership!, actorFromRequest(req), req);
  res.status(201).json({ invitation });
}));
orgInvitationsRouter.post('/:invitationId/resend', manageMembers, asyncHandler(async (req, res) => {
  res.json({ invitation: await invitations.resendInvitation(req.organization!, req.params.invitationId, req.membership!, actorFromRequest(req), req) });
}));
orgInvitationsRouter.delete('/:invitationId', manageMembers, asyncHandler(async (req, res) => {
  res.json({ invitation: await invitations.revokeInvitation(req.organization!.id, req.params.invitationId, req.membership!, actorFromRequest(req), req) });
}));

/**
 * /api/public/invitations: the invitee, holding the emailed link. The secret travels in the request
 * body (never the URL), so it cannot appear in request logs. Limited per network.
 */
export const publicInvitationsRouter = Router();
const invitationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', statusCode: 429, message: 'Too many attempts from this network. Please wait a few minutes.' },
});
const tokenField = z.string().trim().min(20).max(200);

publicInvitationsRouter.post('/preview', invitationLimiter, validateBody(z.object({ token: tokenField }).strict()), asyncHandler(async (req, res) => {
  res.json(await invitations.previewInvitation((req.body as { token: string }).token));
}));
publicInvitationsRouter.post(
  '/accept',
  invitationLimiter,
  validateBody(z.object({ token: tokenField, fullName: z.string().trim().min(1).max(120).optional(), password: z.string().min(1).max(200) }).strict()),
  asyncHandler(async (req, res) => {
    const { token, fullName, password } = req.body as { token: string; fullName?: string; password: string };
    // A new account's password follows the platform's rule; an existing account keeps its own.
    res.status(201).json(await invitations.acceptInvitation(token, { fullName, password }, req));
  })
);
