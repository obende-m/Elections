import type { Request, Response } from 'express';
import { AppError } from '../../middleware/errorHandler';
import { toCsv } from '../../lib/csv';
import { writeAuditLog } from '../../lib/audit';
import * as voterService from './voter.service';
import { importVoters } from './voter.import';
import { actorFromRequest } from '../../lib/actor';
import type { CreateVoterInput, ListVotersQuery, UpdateVoterInput } from './voter.validation';

export async function list(req: Request, res: Response) {
  const election = req.election!;
  const result = await voterService.listVoters(election.id, req.query as unknown as ListVotersQuery);
  res.json(result);
}

export async function getOne(req: Request, res: Response) {
  const election = req.election!;
  const voter = await voterService.getVoter(election.id, req.params.id);
  res.json({ voter });
}

export async function create(req: Request, res: Response) {
  const election = req.election!;
  const voter = await voterService.createVoter(election.id, req.body as CreateVoterInput, actorFromRequest(req), req);
  res.status(201).json({ voter });
}

export async function update(req: Request, res: Response) {
  const election = req.election!;
  const voter = await voterService.updateVoter(
    election.id,
    req.params.id,
    req.body as UpdateVoterInput,
    actorFromRequest(req),
    req
  );
  res.json({ voter });
}

export async function remove(req: Request, res: Response) {
  const election = req.election!;
  await voterService.deleteVoter(election.id, req.params.id, actorFromRequest(req), req);
  res.status(204).send();
}

export async function activate(req: Request, res: Response) {
  const election = req.election!;
  const voter = await voterService.setVoterActive(election.id, req.params.id, true, actorFromRequest(req), req);
  res.json({ voter });
}

export async function deactivate(req: Request, res: Response) {
  const election = req.election!;
  const voter = await voterService.setVoterActive(election.id, req.params.id, false, actorFromRequest(req), req);
  res.json({ voter });
}

export async function revokeToken(req: Request, res: Response) {
  const election = req.election!;
  const token = await voterService.revokeToken(election.id, req.params.id, actorFromRequest(req), req);
  res.json({ token });
}

export async function importFile(req: Request, res: Response) {
  if (!req.file) throw new AppError('No file was uploaded', 400);
  const election = req.election!;
  const report = await importVoters(election.id, req.file, actorFromRequest(req), req);
  res.json({ report });
}

export async function resolveToken(req: Request, res: Response) {
  const resolution = await voterService.resolveVotingToken(req.params.token, req);
  res.json(resolution);
}

export async function exportVotersCsv(req: Request, res: Response) {
  const election = req.election!;
  const voters = await voterService.exportVoters(election.id, req.query as unknown as ListVotersQuery);
  await writeAuditLog({
    action: 'VOTER_LIST_EXPORTED',
    actorId: req.user!.sub,
    actorRole: actorFromRequest(req).role,
    actorName: req.user!.fullName,
    electionId: election.id,
    metadata: { count: voters.length },
    req,
  });
  const csv = toCsv(voters, [
    { key: 'membershipNumber', header: 'Membership Number' },
    { key: 'fullName', header: 'Full Name' },
    { key: 'email', header: 'Email Address' },
    { key: 'phone', header: 'Phone Number' },
    { key: 'ward', header: 'Ward' },
    { key: 'isActive', header: 'Active' },
    { key: 'votingStatus', header: 'Voting Status' },
  ]);
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="voters.csv"');
  res.send(csv);
}

