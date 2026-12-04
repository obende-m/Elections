/**
 * Permission checks for the admin UI now come from the current organisation membership:
 * use `useWorkspace().can('<permission>')` (features/workspace/WorkspaceContext.tsx). The list is
 * resolved by the server from the permission matrix (server/src/lib/permissions.ts), which also
 * enforces it on every request.
 */
export {};
