import { Router } from 'express';
import * as electionController from './election.controller';
import { validateBody } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';
import { duplicateElectionSchema, lockReasonSchema, unlockReasonSchema, updateElectionSchema, upsertElectionSchema } from './election.validation';

/** Mounted at /api/orgs/:orgId/elections (organisation already resolved and verified). */
export const orgElectionsRouter = Router();
orgElectionsRouter.get('/', requireOrgPermission('org.view'), asyncHandler(electionController.list));
orgElectionsRouter.post('/', requireOrgPermission('election.create'), validateBody(upsertElectionSchema), asyncHandler(electionController.create));

/** Mounted at /api/orgs/:orgId/elections/:electionId (election resolved inside the organisation). */
export const electionRouter = Router();
electionRouter.get('/', requireOrgPermission('org.view'), asyncHandler(electionController.get));
electionRouter.patch('/', requireOrgPermission('election.edit'), validateBody(updateElectionSchema), asyncHandler(electionController.update));
// Opening/pausing/closing an election decides when voting happens and certifies results, so it is
// committee business, not an ordinary data-entry permission.
electionRouter.post('/open', requireOrgPermission('election.lifecycle'), asyncHandler(electionController.open));
electionRouter.post('/pause', requireOrgPermission('election.lifecycle'), asyncHandler(electionController.pause));
electionRouter.post('/resume', requireOrgPermission('election.lifecycle'), asyncHandler(electionController.resume));
electionRouter.post('/close', requireOrgPermission('election.lifecycle'), asyncHandler(electionController.close));
electionRouter.post('/lock', requireOrgPermission('election.lock'), validateBody(lockReasonSchema), asyncHandler(electionController.lock));
// Unlocking and archiving are the most senior election actions (owner / committee chair).
electionRouter.post('/unlock', requireOrgPermission('election.unlock'), validateBody(unlockReasonSchema), asyncHandler(electionController.unlock));
electionRouter.post('/archive', requireOrgPermission('election.archive'), asyncHandler(electionController.archive));
// A new draft built from this one (any status, including closed/archived): same organisation only.
electionRouter.post('/duplicate', requireOrgPermission('election.create'), validateBody(duplicateElectionSchema), asyncHandler(electionController.duplicate));
