import { Router } from 'express';
import * as positionController from './position.controller';
import { validateBody } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';
import { createPositionSchema, updatePositionSchema } from './position.validation';

/** Mounted at /api/orgs/:orgId/elections/:electionId/positions. */
const router = Router();
const manage = requireOrgPermission('ballot.manage');

router.get('/', requireOrgPermission('org.view'), asyncHandler(positionController.list));
router.post('/', manage, validateBody(createPositionSchema), asyncHandler(positionController.create));
router.patch('/:id', manage, validateBody(updatePositionSchema), asyncHandler(positionController.update));
router.delete('/:id', manage, asyncHandler(positionController.remove));

export default router;
