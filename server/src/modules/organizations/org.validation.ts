import { z } from 'zod';

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === '' ? null : v));

/** Organisation settings an org admin may change. Slug, type and status are platform-managed. */
export const updateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: optionalText(2000),
    contactEmail: z.string().trim().email().nullable().optional().or(z.literal('').transform(() => null)),
    contactPhone: optionalText(40),
    website: z.string().trim().url().nullable().optional().or(z.literal('').transform(() => null)),
    address: optionalText(300),
    registrationNumber: optionalText(80),
    timezone: z.string().trim().min(1).max(64).optional(),
    defaultCountryCode: z.string().trim().regex(/^\d{1,4}$/, 'Calling code digits only, e.g. 234').nullable().optional().or(z.literal('').transform(() => null)),
  })
  .strict();

export type UpdateOrganizationBody = z.infer<typeof updateOrganizationSchema>;
