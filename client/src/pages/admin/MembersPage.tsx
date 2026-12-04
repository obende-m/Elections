import { useState } from 'react';
import { ActionMenu, Badge, Button, Card, DataTable, PageHeader, useConfirm, useToast, type DataTableColumn } from '../../components/ui';
import { useAuth } from '../../features/auth/AuthContext';
import { useWorkspace } from '../../features/workspace/WorkspaceContext';
import { ORG_ROLE_DESCRIPTION, ORG_ROLE_LABEL, type OrgRole } from '../../features/auth/types';
import { useChangeMemberRole, useInvitations, useMembers, useRemoveMember, useResendInvitation, useResetMemberPassword, useRevokeInvitation, useSetMemberStatus, type Invitation, type Member } from '../../features/members/membersApi';
import { InviteMemberModal } from '../../features/members/InviteMemberModal';
import { AddMemberModal, ResetPasswordModal } from '../../features/members/MemberModals';

const ALL_ROLES: OrgRole[] = ['ORG_OWNER', 'ORG_ADMIN', 'COMMITTEE_CHAIR', 'COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR'];
const ROLE_VARIANT: Record<OrgRole, 'teal' | 'gold' | 'outline'> = {
  ORG_OWNER: 'teal',
  ORG_ADMIN: 'teal',
  COMMITTEE_CHAIR: 'gold',
  COMMITTEE_MEMBER: 'gold',
  ELECTION_OFFICER: 'outline',
  AUDITOR: 'outline',
};

/** Mirrors canManageRole in server/src/lib/permissions.ts (the server enforces it). */
function manageableBy(actor: OrgRole): OrgRole[] {
  if (actor === 'ORG_OWNER') return ALL_ROLES;
  if (actor === 'ORG_ADMIN') return ALL_ROLES.filter((r) => r !== 'ORG_OWNER');
  if (actor === 'COMMITTEE_CHAIR') return ['COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR'];
  return [];
}

/** People and roles in the current organisation. Everyone can see who is on the team; changing it needs member/committee management. */
export function MembersPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const { user } = useAuth();
  const { organization } = useWorkspace();
  const { data, isLoading, isError, error, refetch } = useMembers();
  const [addOpen, setAddOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<Member | null>(null);
  const changeRole = useChangeMemberRole();
  const setStatus = useSetMemberStatus();
  const removeMember = useRemoveMember();
  const resetPassword = useResetMemberPassword();

  const assignable = manageableBy(organization.role);
  const members = data?.members ?? [];
  const invitesQuery = useInvitations(assignable.length > 0);
  const emailAvailable = invitesQuery.data?.emailAvailable ?? false;
  const invitations = invitesQuery.data?.invitations ?? [];
  const resendInvitation = useResendInvitation();
  const revokeInvitation = useRevokeInvitation();

  const fail = (title: string) => (err: unknown) => toast({ title, description: err instanceof Error ? err.message : undefined, variant: 'error' });

  const onChangeRole = async (m: Member, role: OrgRole) => {
    if (!(await confirm({ title: `Make ${m.fullName} ${ORG_ROLE_LABEL[role]}?`, message: `${ORG_ROLE_DESCRIPTION[role]}. The change applies on their next action.`, confirmLabel: 'Change role' }))) return;
    await changeRole.mutateAsync({ id: m.membershipId, role }).then(() => toast({ title: 'Role changed', description: `${m.fullName} is now ${ORG_ROLE_LABEL[role]}.`, variant: 'success' }), fail('Could not change role'));
  };

  const onToggleStatus = async (m: Member) => {
    const suspend = m.status === 'ACTIVE';
    if (suspend && !(await confirm({ title: `Suspend ${m.fullName}?`, message: `They lose access to ${organization.name} on their next request. Other organizations they belong to are not affected.`, confirmLabel: 'Suspend', tone: 'danger' }))) return;
    await setStatus.mutateAsync({ id: m.membershipId, active: !suspend }).then(() => toast({ title: suspend ? 'Member suspended' : 'Member reactivated', description: m.fullName, variant: 'success' }), fail('Could not update member'));
  };

  const onRemove = async (m: Member) => {
    if (!(await confirm({ title: `Remove ${m.fullName} from ${organization.name}?`, message: 'Their access here ends immediately. Their account and any other organizations are untouched, and their past activity stays in the audit trail.', confirmLabel: 'Remove', tone: 'danger' }))) return;
    await removeMember.mutateAsync(m.membershipId).then(() => toast({ title: 'Member removed', description: m.fullName, variant: 'success' }), fail('Could not remove member'));
  };

  const onReset = async (password: string) => {
    if (!resetTarget) return;
    await resetPassword.mutateAsync({ id: resetTarget.membershipId, password }).then(() => {
      toast({ title: 'Password reset', description: `${resetTarget.fullName} has been signed out everywhere.`, variant: 'success' });
      setResetTarget(null);
    }, fail('Could not reset password'));
  };

  const columns: DataTableColumn<Member>[] = [
    {
      key: 'person',
      header: 'Member',
      sortValue: (m) => m.fullName,
      render: (m) => (
        <div className="min-w-0">
          <p className="font-medium">
            {m.fullName}
            {m.userId === user?.id && <span className="ml-2 text-[0.75rem] text-secondary">(you)</span>}
          </p>
          <p className="text-[0.8125rem] text-secondary truncate">{m.email}</p>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      sortValue: (m) => ALL_ROLES.indexOf(m.role),
      render: (m) => (
        <div>
          <Badge variant={ROLE_VARIANT[m.role]}>{ORG_ROLE_LABEL[m.role]}</Badge>
          <p className="mt-1 text-[0.75rem] text-secondary hidden md:block">{ORG_ROLE_DESCRIPTION[m.role]}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (m) => (
        <Badge variant={m.status === 'ACTIVE' && m.accountActive ? 'success' : 'neutral'} dot>
          {!m.accountActive ? 'Account disabled' : m.status === 'ACTIVE' ? 'Active' : 'Suspended'}
        </Badge>
      ),
    },
    { key: 'since', header: 'Member since', hideOnMobile: true, sortValue: (m) => m.createdAt, render: (m) => <span className="text-secondary tabular">{new Date(m.createdAt).toLocaleDateString()}</span> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (m) => {
        const canManage = m.userId !== user?.id && assignable.includes(m.role);
        if (!canManage) return null;
        return (
          <div className="flex justify-end">
            <ActionMenu
              label={`Actions for ${m.fullName}`}
              items={[
                ...assignable.filter((r) => r !== m.role).map((r) => ({ label: `Make ${ORG_ROLE_LABEL[r]}`, icon: 'badge', onSelect: () => onChangeRole(m, r) })),
                { label: 'Reset password', icon: 'key', onSelect: () => setResetTarget(m) },
                { label: m.status === 'ACTIVE' ? 'Suspend' : 'Reactivate', icon: m.status === 'ACTIVE' ? 'block' : 'check_circle', tone: m.status === 'ACTIVE' ? 'danger' : 'default', onSelect: () => onToggleStatus(m) },
                { label: `Remove from ${organization.name}`, icon: 'person_remove', tone: 'danger', onSelect: () => onRemove(m) },
              ]}
            />
          </div>
        );
      },
    },
  ];

  const onResend = async (i: Invitation) => {
    await resendInvitation.mutateAsync(i.id).then(() => toast({ title: 'Invitation sent again', description: `A new link went to ${i.email}; the previous one no longer works.`, variant: 'success' }), fail('Could not resend'));
  };

  const onRevoke = async (i: Invitation) => {
    if (!(await confirm({ title: `Withdraw the invitation to ${i.email}?`, message: 'The link they received stops working.', confirmLabel: 'Withdraw', tone: 'danger' }))) return;
    await revokeInvitation.mutateAsync(i.id).then(() => toast({ title: 'Invitation withdrawn', description: i.email, variant: 'success' }), fail('Could not withdraw'));
  };

  const INVITE_STATUS: Record<Invitation['status'], { label: string; variant: 'success' | 'neutral' | 'gold' }> = {
    PENDING: { label: 'Waiting', variant: 'gold' },
    ACCEPTED: { label: 'Joined', variant: 'success' },
    REVOKED: { label: 'Withdrawn', variant: 'neutral' },
    EXPIRED: { label: 'Expired', variant: 'neutral' },
  };

  const inviteColumns: DataTableColumn<Invitation>[] = [
    { key: 'email', header: 'Invited', render: (i) => <span className="font-medium break-all">{i.email}</span> },
    { key: 'role', header: 'Role', render: (i) => <Badge variant={ROLE_VARIANT[i.role]}>{ORG_ROLE_LABEL[i.role]}</Badge> },
    { key: 'status', header: 'Status', render: (i) => <Badge variant={INVITE_STATUS[i.status].variant} dot>{INVITE_STATUS[i.status].label}</Badge> },
    {
      key: 'when',
      header: 'Details',
      hideOnMobile: true,
      render: (i) => (
        <span className="text-[0.8125rem] text-secondary">
          {i.status === 'PENDING' ? `Expires ${new Date(i.expiresAt).toLocaleDateString()} · sent ${i.sendCount}×` : i.status === 'ACCEPTED' && i.acceptedAt ? `Joined ${new Date(i.acceptedAt).toLocaleDateString()}` : `Invited ${new Date(i.createdAt).toLocaleDateString()}`}
          {i.invitedByName ? ` · by ${i.invitedByName}` : ''}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (i) =>
        i.status === 'PENDING' && assignable.includes(i.role) ? (
          <div className="flex justify-end">
            <ActionMenu
              label={`Actions for the invitation to ${i.email}`}
              items={[
                ...(emailAvailable ? [{ label: 'Send again', icon: 'send', onSelect: () => onResend(i) }] : []),
                { label: 'Withdraw', icon: 'cancel', tone: 'danger' as const, onSelect: () => onRevoke(i) },
              ]}
            />
          </div>
        ) : null,
    },
  ];

  const committee = members.filter((m) => m.role === 'COMMITTEE_CHAIR' || m.role === 'COMMITTEE_MEMBER');

  return (
    <>
      <PageHeader
        kicker="Administration"
        title="Members & committee"
        description={`Who can work in ${organization.name}, and what each person may do. Roles here never apply to any other organization.`}
        actions={
          assignable.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {emailAvailable && (
                <Button leftIcon="forward_to_inbox" onClick={() => setInviteOpen(true)}>
                  Invite by email
                </Button>
              )}
              <Button variant={emailAvailable ? 'secondary' : 'primary'} leftIcon="group_add" onClick={() => setAddOpen(true)}>
                {emailAvailable ? 'Add with password' : 'Add member'}
              </Button>
            </div>
          ) : undefined
        }
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <p className="eyebrow">Members</p>
          <p className="mt-1 font-serif text-[1.75rem] tabular">{members.filter((m) => m.status === 'ACTIVE').length}</p>
        </div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 sm:col-span-2">
          <p className="eyebrow">Electoral committee</p>
          <p className="mt-2 text-[0.875rem]">{committee.length ? committee.map((m) => `${m.fullName}${m.role === 'COMMITTEE_CHAIR' ? ' (chair)' : ''}`).join(' · ') : 'No committee members assigned yet.'}</p>
        </div>
      </div>
      <Card className="overflow-hidden">
        <DataTable columns={columns} rows={members} rowKey={(m) => m.membershipId} label="Organization members" emptyMessage="No members found." isLoading={isLoading} error={isError ? error : undefined} onRetry={() => refetch()} />
      </Card>
      {assignable.length > 0 && invitations.length > 0 && (
        <Card className="overflow-hidden">
          <div className="border-b border-outline-variant px-5 py-4 sm:px-6">
            <h2 className="font-serif text-[1.25rem]">Invitations</h2>
            <p className="text-[0.8125rem] text-secondary">Links go only to the invitee’s inbox; nobody here can see them.</p>
          </div>
          <DataTable columns={inviteColumns} rows={invitations} rowKey={(i) => i.id} label="Invitations" emptyMessage="No invitations." />
        </Card>
      )}
      {assignable.length > 0 && !invitesQuery.isLoading && !emailAvailable && (
        <p className="text-[0.8125rem] text-secondary">Email invitations appear here once email is set up on the server. Until then, add members with an initial password.</p>
      )}
      <InviteMemberModal open={inviteOpen} assignable={assignable} onClose={() => setInviteOpen(false)} onSuccess={(msg) => toast({ title: msg, variant: 'success' })} />
      <AddMemberModal open={addOpen} assignable={assignable} onClose={() => setAddOpen(false)} onSuccess={(msg) => toast({ title: msg, variant: 'success' })} />
      <ResetPasswordModal open={resetTarget !== null} fullName={resetTarget?.fullName ?? ''} loading={resetPassword.isPending} onClose={() => setResetTarget(null)} onConfirm={onReset} />
    </>
  );
}
