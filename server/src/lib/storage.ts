import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let client: SupabaseClient | null = null;

function getClient(): SupabaseClient {
  if (client) return client;

  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set to use file storage');
  }

  client = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
  return client;
}

function bucketName(): string {
  return process.env.SUPABASE_PHOTOS_BUCKET || 'candidate-photos';
}

/**
 * Where public images live. Supabase Storage in deployment; tests swap in an in-memory backend. Only
 * published material goes here (candidate photos, organisation logos): the bucket is public-read.
 */
export interface StorageBackend {
  put(path: string, data: Buffer, contentType: string): Promise<string>;
  remove(paths: string[]): Promise<void>;
}

const supabaseBackend: StorageBackend = {
  async put(path, data, contentType) {
    const { error } = await getClient().storage.from(bucketName()).upload(path, data, { contentType, upsert: true });
    if (error) throw new Error(`Upload failed: ${error.message}`);
    return getClient().storage.from(bucketName()).getPublicUrl(path).data.publicUrl;
  },
  async remove(paths) {
    await getClient().storage.from(bucketName()).remove(paths);
  },
};

let backendOverride: StorageBackend | null = null;

export function setStorageForTests(backend: StorageBackend | null): void {
  if (process.env.NODE_ENV !== 'test') throw new Error('setStorageForTests is only available in tests');
  backendOverride = backend;
}

function backend(): StorageBackend | null {
  if (backendOverride) return backendOverride;
  return process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY ? supabaseBackend : null;
}

/** The real type of an image from its first bytes; the browser-supplied content type is never trusted. */
export function sniffImage(buf: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

/** Stores an organisation's logo at orgs/{id}/logo.{ext}; the returned URL changes on every upload so caches refresh. */
export async function uploadOrganizationLogo(organizationId: string, buffer: Buffer): Promise<string> {
  const store = backend();
  if (!store) throw new StorageUnavailableError();
  const type = sniffImage(buffer);
  if (!type) throw new InvalidImageError();
  // Remove any other format first so only one logo file exists per organisation.
  await store.remove(['png', 'jpg', 'webp'].map((e) => `orgs/${organizationId}/logo.${e}`)).catch(() => undefined);
  const url = await store.put(`orgs/${organizationId}/logo.${extensionFor(type)}`, buffer, type);
  return `${url}${url.includes('?') ? '&' : '?'}v=${Date.now()}`;
}

export async function removeOrganizationLogo(organizationId: string): Promise<void> {
  const store = backend();
  if (!store) return;
  await store.remove(['png', 'jpg', 'webp'].map((e) => `orgs/${organizationId}/logo.${e}`));
}

export class StorageUnavailableError extends Error {
  constructor() {
    super('File storage is not configured on this server.');
  }
}

export class InvalidImageError extends Error {
  constructor() {
    super('The file is not a JPG, PNG or WEBP image.');
  }
}

function extensionFor(mimetype: string): string {
  switch (mimetype) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    default:
      return 'jpg';
  }
}

/**
 * Uploads a candidate's photo to a deterministic path (`candidates/{candidateId}.{ext}`) with
 * upsert so re-uploading naturally replaces the previous file — no orphaned versions to clean up.
 * Returns the public URL to store on `candidate.photoUrl`.
 */
export async function uploadCandidatePhoto(candidateId: string, buffer: Buffer, _declaredType: string): Promise<string> {
  const store = backend();
  if (!store) throw new StorageUnavailableError();
  // The declared type comes from the browser; the bytes decide (no SVG/HTML disguised as an image).
  const type = sniffImage(buffer);
  if (!type) throw new InvalidImageError();
  return store.put(`candidates/${candidateId}.${extensionFor(type)}`, buffer, type);
}

/** Best-effort delete of every possible extension for this candidate — the caller doesn't track which one is live. */
export async function removeCandidatePhoto(candidateId: string): Promise<void> {
  const store = backend();
  if (!store) return;
  await store.remove(['jpg', 'png', 'webp'].map((ext) => `candidates/${candidateId}.${ext}`));
}

/** Whether candidate photo storage is configured on this server. */
export function storageConfigured(): boolean {
  return backend() !== null;
}

/** Copies one candidate's photo to another candidate's deterministic path (used when duplicating an election). */
export async function copyCandidatePhoto(fromCandidateId: string, toCandidateId: string, sourceUrl: string): Promise<string | null> {
  const ext = /\.(png|webp|jpg)(\?|$)/i.exec(sourceUrl)?.[1]?.toLowerCase() ?? 'jpg';
  const from = `candidates/${fromCandidateId}.${ext}`;
  const to = `candidates/${toCandidateId}.${ext}`;
  const { error } = await getClient().storage.from(bucketName()).copy(from, to);
  if (error) return null;
  return getClient().storage.from(bucketName()).getPublicUrl(to).data.publicUrl;
}
