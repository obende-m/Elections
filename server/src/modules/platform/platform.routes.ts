import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePlatformPermission } from '../../middleware/auth.middleware';
import { validateBody, validateQuery } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { actorFromRequest } from '../../lib/actor';
import * as platformService from './platform.service';
import * as consoleService from './platform.console';
import * as monitoring from './platform.monitoring';
import { getPlatformSettings, updatePlatformSettings, type PlatformSettingsUpdate } from './platform.settings';
import { changeOrganizationStatusSchema, createOrganizationSchema, type ChangeOrganizationStatusInput, type CreateOrganizationInput } from './platform.validation';

/**
 * Platform administration (/api/platform). Gated by PLATFORM roles only; nothing here exposes an
 * organisation's election data (voters, tokens, ballots, results). See docs/DECISIONS.md D-006.
 */
const router = Router();
router.use(requireAuth);

const view = requirePlatformPermission('platform.organizations.view');
const manage = requirePlatformPermission('platform.organizations.manage');

router.get('/overview', view, asyncHandler(async (_req, res) => {
  res.json(await consoleService.getOverview());
}));

router.get('/health', view, asyncHandler(async (_req, res) => {
  res.json(await consoleService.getHealth());
}));

router.get('/organizations', view, asyncHandler(async (_req, res) => {
  res.json({ organizations: await platformService.listOrganizations() });
}));

router.get('/organizations/:id', view, asyncHandler(async (req, res) => {
  res.json(await consoleService.getOrganizationDetail(req.params.id));
}));

router.post('/organizations', manage, validateBody(createOrganizationSchema), asyncHandler(async (req, res) => {
  const organization = await platformService.createOrganization(req.body as CreateOrganizationInput, actorFromRequest(req), req);
  res.status(201).json({ organization });
}));

router.post('/organizations/:id/status', manage, validateBody(changeOrganizationStatusSchema), asyncHandler(async (req, res) => {
  const organization = await platformService.changeOrganizationStatus(req.params.id, req.body as ChangeOrganizationStatusInput, actorFromRequest(req), req);
  res.json({ organization });
}));

// ---- Platform staff (super admin only) -------------------------------------------------------------
const staffSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(['PLATFORM_SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT']).nullable(),
});

router.get('/staff', requirePlatformPermission('platform.users.manage'), asyncHandler(async (_req, res) => {
  res.json({ staff: await consoleService.listPlatformStaff() });
}));

router.post('/staff', requirePlatformPermission('platform.users.manage'), validateBody(staffSchema), asyncHandler(async (req, res) => {
  const { email, role } = req.body as z.infer<typeof staffSchema>;
  res.json({ user: await consoleService.setPlatformRole(email, role, actorFromRequest(req), req) });
}));

// ---- Platform audit trail --------------------------------------------------------------------------
const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().trim().max(80).optional(),
});

router.get('/audit', requirePlatformPermission('platform.audit.view'), validateQuery(auditQuerySchema), asyncHandler(async (req, res) => {
  res.json(await consoleService.listPlatformAudit(req.query as unknown as z.infer<typeof auditQuerySchema>));
}));

// ---- Activity and messaging monitoring (counts only) ----------------------------------------------
const activityQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(14) });

router.get('/activity', view, validateQuery(activityQuerySchema), asyncHandler(async (req, res) => {
  res.json(await monitoring.getActivity((req.query as unknown as z.infer<typeof activityQuerySchema>).days));
}));

router.get('/messaging', view, asyncHandler(async (_req, res) => {
  res.json(await monitoring.getMessagingStatus());
}));

// ---- Users across the platform (super admin only) --------------------------------------------------
const usersQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const userStatusSchema = z.object({
  isActive: z.boolean(),
  reason: z.string().trim().max(500).optional(),
}).strict();

router.get('/users', requirePlatformPermission('platform.users.manage'), validateQuery(usersQuerySchema), asyncHandler(async (req, res) => {
  res.json(await monitoring.listUsers(req.query as unknown as z.infer<typeof usersQuerySchema>));
}));

router.post('/users/:id/status', requirePlatformPermission('platform.users.manage'), validateBody(userStatusSchema), asyncHandler(async (req, res) => {
  const { isActive, reason } = req.body as z.infer<typeof userStatusSchema>;
  res.json({ user: await monitoring.setUserActive(req.params.id, isActive, reason, actorFromRequest(req), req) });
}));

// ---- Platform settings -----------------------------------------------------------------------------
const optionalText = (max: number) => z.union([z.string().trim().max(max), z.null()]).transform((v) => (v === '' ? null : v));
const settingsSchema = z.object({
  registrationOpen: z.boolean().optional(),
  supportEmail: z.union([z.string().trim().email(), z.literal(''), z.null()]).transform((v) => (v ? v : null)).optional(),
  announcement: optionalText(300).optional(),
}).strict();

router.get('/settings', view, asyncHandler(async (_req, res) => {
  res.json({ settings: await getPlatformSettings() });
}));

router.put('/settings', requirePlatformPermission('platform.settings.manage'), validateBody(settingsSchema), asyncHandler(async (req, res) => {
  res.json({ settings: await updatePlatformSettings(req.body as PlatformSettingsUpdate, actorFromRequest(req), req) });
}));

export default router;
