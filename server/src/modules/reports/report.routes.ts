import { Router } from 'express';
import * as reportController from './report.controller';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';

/** Mounted at /api/orgs/:orgId/elections/:electionId/reports. */
const router = Router();

// :type in {summary, positions, participation, audit}, :format in {pdf, xlsx, csv}. All build on
// analytics.service.ts's getElectionAnalytics (see report.service.ts).
router.get('/:type/:format', requireOrgPermission('reports.export'), asyncHandler(reportController.download));

export default router;
