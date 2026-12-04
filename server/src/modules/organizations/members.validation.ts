import { z } from 'zod';

const orgRole = z.enum(['ORG_OWNER', 'ORG_ADMIN', 'COMMITTEE_CHAIR', 'COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR']);
const password = z.string().min(12, 'Password must be at least 12 characters long');

export const addMemberSchema = z.object({
  email: z.string().trim().email(),
  fullName: z.string().trim().min(1).max(120).optional(),
  role: orgRole,
  /** Only used when the email has no account yet. */
  password: password.optional(),
});

export const changeMemberRoleSchema = z.object({ role: orgRole });
export const resetMemberPasswordSchema = z.object({ password });

export type AddMemberInput = z.infer<typeof addMemberSchema>;
export type ChangeMemberRoleInput = z.infer<typeof changeMemberRoleSchema>;
export type ResetMemberPasswordInput = z.infer<typeof resetMemberPasswordSchema>;
