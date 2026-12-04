import type { Request } from 'express';

/** The authenticated person performing a mutation, for audit-log attribution. */
export interface Actor {
  id: string;
  fullName: string;
  /** The role they acted in: their membership role inside an organisation, their platform role otherwise. */
  role: string;
}

export function actorFromRequest(req: Request): Actor {
  return {
    id: req.user!.sub,
    fullName: req.user!.fullName,
    role: req.membership?.role ?? req.user!.platformRole ?? 'USER',
  };
}
