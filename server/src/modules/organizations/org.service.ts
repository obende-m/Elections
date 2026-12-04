import type { OrgRole, Organization, OrganizationStatus, OrganizationType, PlatformRole } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../middleware/errorHandler';
import { permissionsFor, platformPermissionsFor, type OrgPermission, type PlatformPermission } from '../../lib/permissions';

export interface MembershipSummary {
  organizationId: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  organizationStatus: OrganizationStatus;
  /** IANA zone; admin screens show schedule and message times in it. */
  timezone: string;
  role: OrgRole;
  permissions: OrgPermission[];
}

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  platformRole: PlatformRole | null;
  platformPermissions: PlatformPermission[];
  organizations: MembershipSummary[];
}

/** Everything the client needs to render its navigation. Only ACTIVE memberships are listed. */
export async function getUserProfile(userId: string): Promise<UserProfile> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      fullName: true,
      platformRole: true,
      memberships: {
        where: { status: 'ACTIVE' },
        include: { organization: { select: { id: true, slug: true, name: true, logoUrl: true, status: true, timezone: true } } },
        orderBy: { organization: { name: 'asc' } },
      },
    },
  });

  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    platformRole: user.platformRole,
    platformPermissions: platformPermissionsFor(user.platformRole),
    organizations: user.memberships.map((m) => ({
      organizationId: m.organization.id,
      slug: m.organization.slug,
      name: m.organization.name,
      logoUrl: m.organization.logoUrl,
      organizationStatus: m.organization.status,
      timezone: m.organization.timezone,
      role: m.role,
      permissions: permissionsFor(m.role),
    })),
  };
}

export interface OrganizationProfile {
  id: string;
  slug: string;
  name: string;
  type: OrganizationType;
  status: OrganizationStatus;
  description: string | null;
  logoUrl: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  address: string | null;
  registrationNumber: string | null;
  timezone: string;
  defaultCountryCode: string | null;
  createdAt: Date;
}

/** Public-to-members profile; deliberately omits approval/suspension internals and raw settings JSON. */
export function toOrganizationProfile(org: Organization): OrganizationProfile {
  return {
    id: org.id,
    slug: org.slug,
    name: org.name,
    type: org.type,
    status: org.status,
    description: org.description,
    logoUrl: org.logoUrl,
    contactEmail: org.contactEmail,
    contactPhone: org.contactPhone,
    website: org.website,
    address: org.address,
    registrationNumber: org.registrationNumber,
    timezone: org.timezone,
    defaultCountryCode: org.defaultCountryCode,
    createdAt: org.createdAt,
  };
}

export interface UpdateOrganizationInput {
  name?: string;
  description?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  website?: string | null;
  address?: string | null;
  registrationNumber?: string | null;
  timezone?: string;
  defaultCountryCode?: string | null;
}

/** Organisation settings an org admin may change. Slug, type and status are platform-managed. */
export async function updateOrganization(organizationId: string, input: UpdateOrganizationInput) {
  if (input.timezone !== undefined && !isValidTimezone(input.timezone)) throw new AppError('Unknown time zone.', 400);
  return prisma.organization.update({ where: { id: organizationId }, data: input });
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The organisation's plan (billing placeholder, D-028): its subscription, else the default plan. */
export async function planFor(organizationId: string) {
  const subscription = await prisma.organizationSubscription.findUnique({ where: { organizationId }, include: { plan: true } });
  const plan = subscription?.plan ?? (await prisma.plan.findFirst({ where: { isDefault: true } }));
  return plan ? { code: plan.code, name: plan.name, status: subscription?.status ?? 'ACTIVE', isDefault: !subscription } : null;
}
