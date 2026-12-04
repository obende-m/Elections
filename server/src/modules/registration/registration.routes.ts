import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { validateBody } from '../../middleware/validate';
import { asyncHandler } from '../../lib/asyncHandler';
import { hashPassword, verifyPassword } from '../../lib/password';
import { writeAuditLog } from '../../lib/audit';
import { RESERVED_SLUGS, SLUG_PATTERN } from '../../lib/organization';
import { isValidTimezone } from '../organizations/org.service';
import { publicPlatformInfo, registrationOpen } from '../platform/platform.settings';

/**
 * Public organisation self-registration (Phase 4), mounted at /api/public. Creates the organisation as
 * PENDING_APPROVAL with the registrant as its owner: they can sign in and see "awaiting approval", but
 * nothing works until a platform admin approves it. Closed from the platform console's settings, or
 * always with PUBLIC_REGISTRATION_ENABLED=false.
 */
const router = Router();

/** Account creation is public here, so it is throttled hard: 5 registrations per hour per IP. */
const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', statusCode: 429, message: 'Too many registration attempts. Please try again later.' },
});

const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase().regex(SLUG_PATTERN, 'Use 3-48 lowercase letters, digits and single hyphens'),
  type: z.enum(['COMMUNITY_ASSOCIATION', 'PROFESSIONAL_ASSOCIATION', 'ALUMNI_ASSOCIATION', 'STUDENT_ASSOCIATION', 'SCHOOL', 'RELIGIOUS_ORGANIZATION', 'UNION', 'COOPERATIVE', 'CLUB', 'OTHER']),
  description: z.string().trim().max(2000).optional(),
  contactEmail: z.string().trim().email(),
  contactPhone: z.string().trim().max(40).optional(),
  registrationNumber: z.string().trim().max(80).optional(),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
  owner: z.object({
    email: z.string().trim().email(),
    fullName: z.string().trim().min(1).max(120),
    password: z.string().min(12, 'Password must be at least 12 characters long'),
  }),
});
type RegisterInput = z.infer<typeof registerSchema>;

router.get('/registration', asyncHandler(async (_req, res) => {
  res.json({ enabled: await registrationOpen() });
}));

/** Public platform information: support contact, the workspace announcement, whether registration is open. */
router.get('/platform', asyncHandler(async (_req, res) => {
  res.json(await publicPlatformInfo());
}));

/** Checked before the limiter: when registration is off the endpoint simply does not exist. */
function requireRegistrationEnabled(_req: import('express').Request, _res: import('express').Response, next: import('express').NextFunction) {
  registrationOpen().then(
    (open) => next(open ? undefined : new AppError('Not found', 404)),
    (err) => next(err)
  );
}

router.post('/organizations/register', requireRegistrationEnabled, registrationLimiter, validateBody(registerSchema), asyncHandler(async (req, res) => {
  const input = req.body as RegisterInput;
  if (RESERVED_SLUGS.has(input.slug)) throw new AppError('This identifier is reserved. Please choose another.', 409);
  if (!isValidTimezone(input.timezone)) throw new AppError('Unknown time zone.', 400);
  if (await prisma.organization.findUnique({ where: { slug: input.slug } })) throw new AppError('An organization with this identifier already exists.', 409);

  const email = input.owner.email.toLowerCase();
  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  // An existing account may only be made owner by someone who can prove it is theirs.
  if (existing && !(existing.isActive && (await verifyPassword(existing.passwordHash, input.owner.password).catch(() => false)))) {
    throw new AppError('An account with this email already exists. Enter that account’s current password to register with it.', 409);
  }
  const passwordHash = existing ? null : await hashPassword(input.owner.password);

  const org = await prisma.$transaction(async (tx) => {
    const created = await tx.organization.create({
      data: {
        name: input.name,
        slug: input.slug,
        type: input.type,
        status: 'PENDING_APPROVAL',
        description: input.description,
        contactEmail: input.contactEmail,
        contactPhone: input.contactPhone,
        registrationNumber: input.registrationNumber,
        timezone: input.timezone,
      },
    });
    const owner = existing ?? (await tx.user.create({ data: { email, fullName: input.owner.fullName, passwordHash: passwordHash! } }));
    await tx.organizationMembership.create({ data: { organizationId: created.id, userId: owner.id, role: 'ORG_OWNER' } });
    return { created, ownerId: owner.id };
  });

  await writeAuditLog({
    action: 'ORGANIZATION_REGISTERED',
    actorId: org.ownerId,
    actorRole: 'ORG_OWNER',
    actorName: existing?.fullName ?? input.owner.fullName,
    targetType: 'ORGANIZATION',
    targetId: org.created.id,
    organizationId: org.created.id,
    metadata: { slug: org.created.slug, type: org.created.type, existingAccount: Boolean(existing) },
    req,
  });

  res.status(201).json({ organization: { id: org.created.id, slug: org.created.slug, name: org.created.name, status: org.created.status } });
}));

export default router;
