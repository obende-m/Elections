import { Router } from 'express';
import * as votingController from './voting.controller';
import { validateBody, validateParams, validateQuery } from '../../middleware/validate';
import { otpSendLimiter, otpVerifyLimiter, votingTokenLimiter } from '../../middleware/rateLimiter';
import { z } from 'zod';
import * as otp from './otp.service';
import { asyncHandler } from '../../lib/asyncHandler';
import { requireOrgPermission } from '../organizations/org.middleware';
import { castVoteSchema, receiptParamsSchema, voteRecordsQuerySchema } from './voting.validation';

/** Public, mounted at /api/voting: the voter's own ballot, keyed by their personal token, not by any admin session. */
export const votingPublicRouter = Router();
votingPublicRouter.get('/ballot/:token', votingTokenLimiter, asyncHandler(votingController.getBallot));
votingPublicRouter.post('/cast/:token', votingTokenLimiter, validateBody(castVoteSchema), asyncHandler(votingController.castVote));
// Phone verification (only for elections that require it): send a code to the registered phone, then check it.
votingPublicRouter.post('/otp/:token/send', otpSendLimiter, asyncHandler(async (req, res) => {
  res.json(await otp.requestOtp(req.params.token, req));
}));
votingPublicRouter.post('/otp/:token/verify', otpVerifyLimiter, validateBody(z.object({ code: z.string().trim().max(12) })), asyncHandler(async (req, res) => {
  res.json(await otp.verifyOtp(req.params.token, (req.body as { code: string }).code, req));
}));

/** Mounted at /api/orgs/:orgId/elections/:electionId/voting. */
const router = Router();
// Individual vote records: committee-level only, never exposed elsewhere; every read is audit-logged.
router.get('/records', requireOrgPermission('votes.records.view'), validateQuery(voteRecordsQuerySchema), asyncHandler(votingController.listVoteRecords));
// Receipt check for disputes: is this reference genuine, whose is it, what happened to their link. Never the choices.
router.get('/receipts/:reference', requireOrgPermission('receipts.verify'), validateParams(receiptParamsSchema), asyncHandler(votingController.verifyReceipt));

export default router;
