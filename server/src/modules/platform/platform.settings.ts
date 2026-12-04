import { prisma } from '../../lib/prisma';
import { runOutsideTenant } from '../../lib/tenantContext';
import { writeAuditLog } from '../../lib/audit';
import type { Actor } from '../../lib/actor';

type Req = import('express').Request;

/**
 * Platform settings (Phase 3): one row, edited by platform super admins in the console. Read on hot
 * paths (registration, the public info endpoint), so it is cached briefly and refreshed on every change.
 */
export interface PlatformSettingsView {
  registrationOpen: boolean;
  /** True when PUBLIC_REGISTRATION_ENABLED=false closes registration whatever the setting says. */
  registrationForcedClosed: boolean;
  supportEmail: string | null;
  announcement: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface PlatformSettingsUpdate {
  registrationOpen?: boolean;
  supportEmail?: string | null;
  announcement?: string | null;
}

const CACHE_MS = 10_000;
let cache: { at: number; value: PlatformSettingsView } | null = null;

function forcedClosed(): boolean {
  return process.env.PUBLIC_REGISTRATION_ENABLED === 'false';
}

export async function getPlatformSettings(): Promise<PlatformSettingsView> {
  if (cache && Date.now() - cache.at < CACHE_MS) return { ...cache.value, registrationForcedClosed: forcedClosed() };
  // Platform-wide, so never read through an organisation's scope.
  const row = await runOutsideTenant(async () =>
    await prisma.platformSettings.findUnique({ where: { id: 'platform' }, include: { updatedBy: { select: { fullName: true } } } })
  );
  const value: PlatformSettingsView = {
    registrationOpen: row?.registrationOpen ?? true,
    registrationForcedClosed: forcedClosed(),
    supportEmail: row?.supportEmail ?? null,
    announcement: row?.announcement ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: row?.updatedBy?.fullName ?? null,
  };
  cache = { at: Date.now(), value };
  return value;
}

/** Whether organisations may register themselves right now. */
export async function registrationOpen(): Promise<boolean> {
  if (forcedClosed()) return false;
  return (await getPlatformSettings()).registrationOpen;
}

export function invalidatePlatformSettings() {
  cache = null;
}

/** What anyone may see: support contact, the workspace announcement and whether registration is open. */
export async function publicPlatformInfo() {
  const s = await getPlatformSettings();
  return { registrationOpen: s.registrationOpen && !forcedClosed(), supportEmail: s.supportEmail, announcement: s.announcement };
}

export async function updatePlatformSettings(input: PlatformSettingsUpdate, actor: Actor, req?: Req): Promise<PlatformSettingsView> {
  const before = await getPlatformSettings();
  const data: PlatformSettingsUpdate = {};
  if (input.registrationOpen !== undefined && input.registrationOpen !== before.registrationOpen) data.registrationOpen = input.registrationOpen;
  if (input.supportEmail !== undefined && input.supportEmail !== before.supportEmail) data.supportEmail = input.supportEmail;
  if (input.announcement !== undefined && input.announcement !== before.announcement) data.announcement = input.announcement;
  const changed = Object.keys(data);
  if (changed.length === 0) return before;

  await prisma.platformSettings.upsert({
    where: { id: 'platform' },
    create: { id: 'platform', ...data, updatedById: actor.id },
    update: { ...data, updatedById: actor.id },
  });
  invalidatePlatformSettings();
  await writeAuditLog({
    action: 'PLATFORM_SETTINGS_UPDATED',
    actorId: actor.id,
    actorRole: actor.role,
    actorName: actor.fullName,
    targetType: 'PLATFORM',
    metadata: { changed, ...(data.registrationOpen !== undefined ? { registrationOpen: data.registrationOpen } : {}) },
    req,
  });
  return getPlatformSettings();
}
