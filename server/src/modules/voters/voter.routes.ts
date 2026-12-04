import { Router } from 'express';
import * as voterController from './voter.controller';
import { validateBody, validateQuery } from '../../middleware/validate';
import { votingTokenLimiter } from '../../middleware/rateLimiter';
import { uploadSpreadsheet } from '../../middleware/upload';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';
import { createVoterSchema, listVotersQuerySchema, updateVoterSchema } from './voter.validation';

/** Public, mounted at /api/voters: a voter opening their personal /vote/:token link. No admin session involved. */
export const voterPublicRouter = Router();
voterPublicRouter.get('/token/:token/resolve', votingTokenLimiter, asyncHandler(voterController.resolveToken));

/** Mounted at /api/orgs/:orgId/elections/:electionId/voters. */
const router = Router();
const view = requireOrgPermission('voters.view');
const manage = requireOrgPermission('voters.manage');
// Links are never issued, shown or sent from here: that is the distribution module's job, and it never
// reveals a link to anyone (D-007). Revoking a link (making it stop working) stays available.
const send = requireOrgPermission('distribution.send');

router.get('/', view, validateQuery(listVotersQuerySchema), asyncHandler(voterController.list));
router.post('/', manage, validateBody(createVoterSchema), asyncHandler(voterController.create));
router.post('/import', manage, uploadSpreadsheet.single('file'), asyncHandler(voterController.importFile));
router.get('/export', view, asyncHandler(voterController.exportVotersCsv));
router.get('/:id', view, asyncHandler(voterController.getOne));
router.patch('/:id', manage, validateBody(updateVoterSchema), asyncHandler(voterController.update));
// Only succeeds while the voter has never had a token issued — see voter.service.ts's deleteVoter.
router.delete('/:id', manage, asyncHandler(voterController.remove));
router.post('/:id/activate', manage, asyncHandler(voterController.activate));
router.post('/:id/deactivate', manage, asyncHandler(voterController.deactivate));
router.post('/:id/token/revoke', send, asyncHandler(voterController.revokeToken));

export default router;
