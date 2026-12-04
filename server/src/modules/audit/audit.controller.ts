import type { Request, Response } from 'express';
import * as auditService from './audit.service';
import type { AuditLogQuery } from './audit.validation';

/** Election trail when mounted under an election, otherwise the whole organisation's trail. Never another tenant's. */
function scopeOf(req: Request): auditService.AuditScope {
  return req.election ? { electionId: req.election.id } : { organizationId: req.organization!.id };
}

export async function list(req: Request, res: Response) {
  res.json(await auditService.listAuditLog(scopeOf(req), req.query as unknown as AuditLogQuery));
}

export async function actions(req: Request, res: Response) {
  res.json({ actions: await auditService.listDistinctActions(scopeOf(req)) });
}
