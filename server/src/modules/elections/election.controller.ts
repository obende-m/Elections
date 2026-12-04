import type { Request, Response } from 'express';
import * as electionService from './election.service';
import { actorFromRequest } from '../../lib/actor';
import type { DuplicateElectionInput, LockReasonInput, UnlockReasonInput, UpdateElectionInput, UpsertElectionInput } from './election.validation';

export async function list(req: Request, res: Response) {
  res.json({ elections: await electionService.listElections(req.organization!.id) });
}

export async function create(req: Request, res: Response) {
  const election = await electionService.createElection(req.organization!, req.body as UpsertElectionInput, actorFromRequest(req), req);
  res.status(201).json({ election });
}

export async function duplicate(req: Request, res: Response) {
  const election = await electionService.duplicateElection(req.election!, req.body as DuplicateElectionInput, actorFromRequest(req), req);
  res.status(201).json({ election });
}

export async function get(req: Request, res: Response) {
  res.json({ election: await electionService.getElectionDetail(req.election!.id) });
}

export async function update(req: Request, res: Response) {
  const election = await electionService.updateElection(req.election!, req.body as UpdateElectionInput, actorFromRequest(req), req);
  res.json({ election });
}

export async function open(req: Request, res: Response) {
  res.json({ election: await electionService.openElection(req.election!, actorFromRequest(req), req) });
}

export async function pause(req: Request, res: Response) {
  res.json({ election: await electionService.pauseElection(req.election!, actorFromRequest(req), req) });
}

export async function resume(req: Request, res: Response) {
  res.json({ election: await electionService.resumeElection(req.election!, actorFromRequest(req), req) });
}

export async function archive(req: Request, res: Response) {
  res.json({ election: await electionService.archiveElection(req.election!, actorFromRequest(req), req) });
}

export async function close(req: Request, res: Response) {
  res.json({ election: await electionService.closeElection(req.election!, actorFromRequest(req), req) });
}

export async function lock(req: Request, res: Response) {
  const { reason } = req.body as LockReasonInput;
  res.json({ election: await electionService.lockElection(req.election!, actorFromRequest(req), reason, req) });
}

export async function unlock(req: Request, res: Response) {
  const { reason } = req.body as UnlockReasonInput;
  res.json({ election: await electionService.unlockElection(req.election!, actorFromRequest(req), reason, req) });
}
