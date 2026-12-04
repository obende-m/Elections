import { Router } from 'express';
import * as candidateController from './candidate.controller';
import { validateBody } from '../../middleware/validate';
import { uploadImage } from '../../middleware/upload';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';
import { createCandidateSchema, updateCandidateSchema } from './candidate.validation';

/** Mounted at /api/orgs/:orgId/elections/:electionId/candidates. */
const router = Router();
const manage = requireOrgPermission('ballot.manage');

router.get('/', requireOrgPermission('org.view'), asyncHandler(candidateController.list));
router.post('/', manage, validateBody(createCandidateSchema), asyncHandler(candidateController.create));
router.patch('/:id', manage, validateBody(updateCandidateSchema), asyncHandler(candidateController.update));
router.delete('/:id', manage, asyncHandler(candidateController.remove));
router.post('/:id/photo', manage, uploadImage.single('photo'), asyncHandler(candidateController.uploadPhoto));
router.delete('/:id/photo', manage, asyncHandler(candidateController.removePhoto));

export default router;
