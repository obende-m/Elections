import { Router } from 'express';
import * as resultsController from './results.controller';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';

/** Mounted at /api/orgs/:orgId/elections/:electionId/results. */
const router = Router();

router.get('/', requireOrgPermission('results.view'), asyncHandler(resultsController.get));
// Recomputes the tally tables from raw Vote rows: a drift-repair safety valve for senior roles only.
router.post('/reconcile', requireOrgPermission('tallies.reconcile'), asyncHandler(resultsController.reconcile));

export default router;
