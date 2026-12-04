import { z } from 'zod';
import { electionSettingsPatchSchema } from '../../lib/electionSettings';

export const upsertElectionSchema = z.object({
  title: z.string().trim().min(1, 'Title is required'),
  year: z.coerce.number().int().min(2000).max(2200),
  description: z.string().trim().optional().or(z.literal('')),
  startTime: z.preprocess((v) => (v === '' ? null : v), z.coerce.date().nullable().optional()),
  endTime: z.preprocess((v) => (v === '' ? null : v), z.coerce.date().nullable().optional()),
});

export const updateElectionSchema = upsertElectionSchema.partial().extend({ settings: electionSettingsPatchSchema.optional() });

export const duplicateElectionSchema = z.object({
  title: z.string().trim().min(1).max(160),
  year: z.coerce.number().int().min(2000).max(2200).optional(),
  /** Copy the electoral roll too (as fresh voters: no links, no votes). */
  includeVoters: z.boolean().default(false),
});

export const lockReasonSchema = z.object({
  reason: z.string().trim().min(5, 'Please provide a brief reason (at least 5 characters).'),
});

export const unlockReasonSchema = z.object({
  reason: z.string().trim().min(10, 'Please provide a justification for unlocking (at least 10 characters).'),
});

export type UpsertElectionInput = z.infer<typeof upsertElectionSchema>;
export type UpdateElectionInput = z.infer<typeof updateElectionSchema>;
export type DuplicateElectionInput = z.infer<typeof duplicateElectionSchema>;
export type LockReasonInput = z.infer<typeof lockReasonSchema>;
export type UnlockReasonInput = z.infer<typeof unlockReasonSchema>;
