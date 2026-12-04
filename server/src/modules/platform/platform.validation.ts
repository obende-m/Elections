import { z } from 'zod';
import { SLUG_PATTERN } from '../../lib/organization';

const orgType = z.enum([
  'COMMUNITY_ASSOCIATION',
  'PROFESSIONAL_ASSOCIATION',
  'ALUMNI_ASSOCIATION',
  'STUDENT_ASSOCIATION',
  'SCHOOL',
  'RELIGIOUS_ORGANIZATION',
  'UNION',
  'COOPERATIVE',
  'CLUB',
  'OTHER',
]);

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase().regex(SLUG_PATTERN, 'Use 3-48 lowercase letters, digits and single hyphens'),
  type: orgType.default('OTHER'),
  description: z.string().trim().max(2000).optional(),
  contactEmail: z.string().trim().email().optional(),
  contactPhone: z.string().trim().max(40).optional(),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
  defaultCountryCode: z.string().trim().regex(/^\d{1,4}$/).optional(),
  /** The first owner. An existing account is linked as-is; a new one needs an initial password. */
  owner: z.object({
    email: z.string().trim().email(),
    fullName: z.string().trim().min(1).max(120).optional(),
    password: z.string().min(12, 'Password must be at least 12 characters long').optional(),
  }),
});

export const changeOrganizationStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'REJECTED', 'ARCHIVED']),
  reason: z.string().trim().max(500).optional(),
});

export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;
export type ChangeOrganizationStatusInput = z.infer<typeof changeOrganizationStatusSchema>;
