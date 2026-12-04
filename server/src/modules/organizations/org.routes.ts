import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import { validateBody } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { actorFromRequest } from '../../lib/actor';
import { writeAuditLog } from '../../lib/audit';
import { resolveOrganization, requireActiveOrganization, requireOrgPermission, resolveElection } from './org.middleware';
import * as orgService from './org.service';
import { listCertifiedResults } from '../analytics/certifiedResults';
import * as members from './members.service';
import { orgInvitationsRouter } from './invitations.routes';
import * as emailSettings from './emailSettings.service';
import { emailSettingsSchema, type EmailSettingsInput } from './emailSettings.validation';
import { addMemberSchema, changeMemberRoleSchema, resetMemberPasswordSchema, type AddMemberInput, type ChangeMemberRoleInput, type ResetMemberPasswordInput } from './members.validation';
import { updateOrganizationSchema, type UpdateOrganizationBody } from './org.validation';
import { permissionsFor } from '../../lib/permissions';
import { uploadImage } from '../../middleware/upload';
import { AppError } from '../../middleware/errorHandler';
import { prisma } from '../../lib/prisma';
import { removeOrganizationLogo, uploadOrganizationLogo } from '../../lib/storage';
import { orgElectionsRouter, electionRouter } from '../elections/election.routes';
import voterRoutes from '../voters/voter.routes';
import candidateRoutes from '../candidates/candidate.routes';
import positionRoutes from '../positions/position.routes';
import resultsRoutes from '../results/results.routes';
import reportRoutes from '../reports/report.routes';
import auditRoutes from '../audit/audit.routes';
import votingRoutes from '../voting/voting.routes';
import distributionRoutes from '../distribution/distribution.routes';

/**
 * Everything an organisation does lives under /api/orgs/:orgId. resolveOrganization admits only the
 * caller's own active memberships; election routes additionally resolve :electionId inside that
 * organisation. See docs/TENANT_SECURITY.md (L4).
 */
const router = Router();
router.use(requireAuth);

// The caller's organisations (same list as /api/auth/me, for convenience).
router.get('/', asyncHandler(async (req: Request, res: Response) => {
  res.json({ organizations: (await orgService.getUserProfile(req.user!.sub)).organizations });
}));

router.use('/:orgId', resolveOrganization);

router.get('/:orgId', asyncHandler(async (req: Request, res: Response) => {
  res.json({
    organization: orgService.toOrganizationProfile(req.organization!),
    membership: { role: req.membership!.role, permissions: permissionsFor(req.membership!.role) },
    plan: await orgService.planFor(req.organization!.id),
  });
}));

router.patch('/:orgId', requireActiveOrganization, requireOrgPermission('org.settings.manage'), validateBody(updateOrganizationSchema), asyncHandler(async (req: Request, res: Response) => {
  const body = req.body as UpdateOrganizationBody;
  const updated = await orgService.updateOrganization(req.organization!.id, body);
  const actor = actorFromRequest(req);
  await writeAuditLog({ action: 'ORGANIZATION_UPDATED', actorId: actor.id, actorRole: actor.role, actorName: actor.fullName, targetType: 'ORGANIZATION', targetId: updated.id, metadata: { changes: body }, req });
  res.json({ organization: orgService.toOrganizationProfile(updated) });
}));

// ---- Logo (public-read image shown on voter screens, reports and the workspace) --------------------
router.post('/:orgId/logo', requireActiveOrganization, requireOrgPermission('org.settings.manage'), uploadImage.single('logo'), asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw new AppError('Choose an image file.', 400);
  if (req.file.size > 2 * 1024 * 1024) throw new AppError('The logo must be 2 MB or smaller.', 400);
  const logoUrl = await uploadOrganizationLogo(req.organization!.id, req.file.buffer);
  const updated = await prisma.organization.update({ where: { id: req.organization!.id }, data: { logoUrl } });
  const actor = actorFromRequest(req);
  await writeAuditLog({ action: 'ORGANIZATION_LOGO_UPDATED', actorId: actor.id, actorRole: actor.role, actorName: actor.fullName, targetType: 'ORGANIZATION', targetId: updated.id, req });
  res.json({ organization: orgService.toOrganizationProfile(updated) });
}));

router.delete('/:orgId/logo', requireActiveOrganization, requireOrgPermission('org.settings.manage'), asyncHandler(async (req: Request, res: Response) => {
  await removeOrganizationLogo(req.organization!.id);
  const updated = await prisma.organization.update({ where: { id: req.organization!.id }, data: { logoUrl: null } });
  const actor = actorFromRequest(req);
  await writeAuditLog({ action: 'ORGANIZATION_LOGO_REMOVED', actorId: actor.id, actorRole: actor.role, actorName: actor.fullName, targetType: 'ORGANIZATION', targetId: updated.id, req });
  res.json({ organization: orgService.toOrganizationProfile(updated) });
}));

// ---- Email sending for voting links (owners and admins; credentials are write-only) -----------------
router.get('/:orgId/email-settings', requireOrgPermission('org.settings.manage'), asyncHandler(async (req: Request, res: Response) => {
  res.json({ settings: await emailSettings.getEmailSettings(req.organization!) });
}));
router.put('/:orgId/email-settings', requireActiveOrganization, requireOrgPermission('org.settings.manage'), validateBody(emailSettingsSchema), asyncHandler(async (req: Request, res: Response) => {
  res.json({ settings: await emailSettings.updateEmailSettings(req.organization!, req.body as EmailSettingsInput, actorFromRequest(req), req) });
}));
router.post('/:orgId/email-settings/test', requireActiveOrganization, requireOrgPermission('org.settings.manage'), asyncHandler(async (req: Request, res: Response) => {
  res.json(await emailSettings.sendTestEmail(req.organization!, actorFromRequest(req), req));
}));

// ---- Members -----------------------------------------------------------------------------------
const membersRouter = Router();
const manageMembers = requireOrgPermission('org.members.manage', 'committee.manage');
membersRouter.get('/', requireOrgPermission('org.view'), asyncHandler(async (req, res) => {
  res.json({ members: await members.listMembers(req.organization!.id) });
}));
membersRouter.post('/', manageMembers, validateBody(addMemberSchema), asyncHandler(async (req, res) => {
  const member = await members.addMember(req.organization!.id, req.body as AddMemberInput, req.membership!, actorFromRequest(req), req);
  res.status(201).json({ member });
}));
membersRouter.patch('/:membershipId/role', manageMembers, validateBody(changeMemberRoleSchema), asyncHandler(async (req, res) => {
  const { role } = req.body as ChangeMemberRoleInput;
  res.json({ member: await members.changeMemberRole(req.organization!.id, req.params.membershipId, role, req.membership!, actorFromRequest(req), req) });
}));
membersRouter.post('/:membershipId/suspend', manageMembers, asyncHandler(async (req, res) => {
  res.json({ member: await members.setMemberStatus(req.organization!.id, req.params.membershipId, 'SUSPENDED', req.membership!, actorFromRequest(req), req) });
}));
membersRouter.post('/:membershipId/reactivate', manageMembers, asyncHandler(async (req, res) => {
  res.json({ member: await members.setMemberStatus(req.organization!.id, req.params.membershipId, 'ACTIVE', req.membership!, actorFromRequest(req), req) });
}));
membersRouter.delete('/:membershipId', manageMembers, asyncHandler(async (req, res) => {
  await members.removeMember(req.organization!.id, req.params.membershipId, req.membership!, actorFromRequest(req), req);
  res.status(204).send();
}));
membersRouter.post('/:membershipId/reset-password', manageMembers, validateBody(resetMemberPasswordSchema), asyncHandler(async (req, res) => {
  const { password } = req.body as ResetMemberPasswordInput;
  await members.resetMemberPassword(req.organization!.id, req.params.membershipId, password, req.membership!, actorFromRequest(req), req);
  res.status(204).send();
}));
router.use('/:orgId/members', requireActiveOrganization, membersRouter);
router.use('/:orgId/invitations', requireActiveOrganization, orgInvitationsRouter);

router.use('/:orgId/audit', requireActiveOrganization, auditRoutes);

// ---- Certified result records: every certified election of this organisation ------------------------
router.get('/:orgId/certified-results', requireActiveOrganization, requireOrgPermission('results.view'), asyncHandler(async (req: Request, res: Response) => {
  res.json({ records: await listCertifiedResults(req.organization!.id) });
}));

// ---- Elections ---------------------------------------------------------------------------------
const electionScoped = Router();
electionScoped.use('/voters', voterRoutes);
electionScoped.use('/candidates', candidateRoutes);
electionScoped.use('/positions', positionRoutes);
electionScoped.use('/results', resultsRoutes);
electionScoped.use('/reports', reportRoutes);
electionScoped.use('/audit', auditRoutes);
electionScoped.use('/voting', votingRoutes);
electionScoped.use('/distribution', distributionRoutes);
electionScoped.use('/', electionRouter);

// Order matters: the election-scoped mount must come before the list/create router.
router.use('/:orgId/elections/:electionId', requireActiveOrganization, resolveElection, electionScoped);
router.use('/:orgId/elections', requireActiveOrganization, orgElectionsRouter);

export default router;
