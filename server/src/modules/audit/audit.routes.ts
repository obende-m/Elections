import { Router } from 'express';
import * as auditController from './audit.controller';
import { validateQuery } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';
import { auditLogQuerySchema } from './audit.validation';

/**
 * Mounted twice: at /api/orgs/:orgId/audit (the whole organisation's trail, including member and
 * settings changes that belong to no election) and at /api/orgs/:orgId/elections/:electionId/audit.
 * The controller scopes by req.election when present, otherwise by req.organization.
 */
const router = Router();

router.get('/', requireOrgPermission('audit.view'), validateQuery(auditLogQuerySchema), asyncHandler(auditController.list));
router.get('/actions', requireOrgPermission('audit.view'), asyncHandler(auditController.actions));

export default router;
