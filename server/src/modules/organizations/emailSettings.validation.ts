import { z } from 'zod';

const blankToNull = <T extends z.ZodTypeAny>(schema: T) => z.union([schema, z.literal('').transform(() => null), z.null()]).optional();

export const emailSettingsSchema = z
  .object({
    mode: z.enum(['PLATFORM', 'OWN_RESEND']).optional(),
    /** Shown as the sender's name; defaults to the organisation's name. */
    senderName: blankToNull(z.string().trim().min(2).max(64)),
    replyTo: blankToNull(z.string().trim().email()),
    fromAddress: blankToNull(z.string().trim().toLowerCase().email()),
    /** Your own Resend plan's daily allowance (100 on Resend's free plan). */
    dailyLimit: z.union([z.coerce.number().int().min(1).max(1_000_000), z.literal('').transform(() => null), z.null()]).optional(),
    /** Write-only. Omit to keep the stored key. */
    apiKey: z.string().trim().regex(/^re_[A-Za-z0-9_]{8,200}$/, 'This does not look like a Resend API key (it starts with re_).').optional(),
    /** Write-only. '' removes it. */
    webhookSecret: z.union([z.string().trim().regex(/^whsec_[A-Za-z0-9+/=]{16,200}$/, 'This does not look like a Resend webhook signing secret (it starts with whsec_).'), z.literal('')]).optional(),
  })
  .strict();

export type EmailSettingsInput = z.infer<typeof emailSettingsSchema>;
