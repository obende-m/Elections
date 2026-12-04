/**
 * The organisation and election the admin UI is currently working in. Set by WorkspaceProvider before
 * any page renders; API modules build their paths from it. The server independently verifies, on every
 * request, that the signed-in person is a member of this organisation and that the election belongs to it.
 */
let current: { orgId: string; electionId: string | null } | null = null;

export function setWorkspace(next: { orgId: string; electionId: string | null } | null) {
  current = next;
}

/** `/orgs/:orgId{suffix}` */
export function orgPath(suffix = ''): string {
  if (!current) throw new Error('No organization selected');
  return `/orgs/${current.orgId}${suffix}`;
}

/** `/orgs/:orgId/elections/:electionId{suffix}` */
export function electionPath(suffix = ''): string {
  if (!current?.electionId) throw new Error('No election selected');
  return `/orgs/${current.orgId}/elections/${current.electionId}${suffix}`;
}

// Remembered choice per browser (a convenience only; always validated against the user's memberships).
const STORAGE_KEY = 'ep.workspace.v1';
interface Stored {
  orgId?: string;
  electionByOrg?: Record<string, string>;
}

function read(): Stored {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Stored;
  } catch {
    return {};
  }
}

function write(next: Stored) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* private mode / storage blocked: the choice simply isn't remembered */
  }
}

export const rememberedWorkspace = {
  orgId: () => read().orgId,
  electionId: (orgId: string) => read().electionByOrg?.[orgId],
  saveOrg: (orgId: string) => write({ ...read(), orgId }),
  saveElection: (orgId: string, electionId: string) => {
    const s = read();
    write({ ...s, electionByOrg: { ...(s.electionByOrg ?? {}), [orgId]: electionId } });
  },
};
