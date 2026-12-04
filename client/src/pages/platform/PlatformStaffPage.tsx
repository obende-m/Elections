import { useState } from 'react';
import { ActionMenu, Badge, Button, Card, CardHeader, CardTitle, DataTable, Field, FormError, PageHeader, SelectField, useConfirm, useToast, type DataTableColumn } from '../../components/ui';
import { useAuth } from '../../features/auth/AuthContext';
import type { PlatformRole } from '../../features/auth/types';
import { PLATFORM_ROLE_LABEL, usePlatformStaff, useSetStaffRole, type StaffMember } from '../../features/platform/platformApi';

const ROLES: PlatformRole[] = ['PLATFORM_SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT'];
const ROLE_HELP: Record<PlatformRole, string> = {
  PLATFORM_SUPER_ADMIN: 'Everything in this console, including platform staff',
  PLATFORM_ADMIN: 'Organizations (create, approve, suspend) and the platform audit',
  PLATFORM_SUPPORT: 'Read-only overview and organization list',
};

/** Super admins only. Platform roles never grant access to any organization's elections. */
export function PlatformStaffPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const confirm = useConfirm();
  const { data, isLoading, isError, error, refetch } = usePlatformStaff();
  const setRole = useSetStaffRole();
  const [email, setEmail] = useState('');
  const [role, setRoleChoice] = useState<PlatformRole>('PLATFORM_SUPPORT');
  const [formError, setFormError] = useState<string | null>(null);

  const apply = async (target: string, next: PlatformRole | null) => {
    try {
      await setRole.mutateAsync({ email: target, role: next });
      toast({ title: next ? `${target} is now ${PLATFORM_ROLE_LABEL[next]}` : `${target} is no longer platform staff`, variant: 'success' });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong.';
      toast({ title: 'Could not change platform role', description: message, variant: 'error' });
      setFormError(message);
      return false;
    }
  };

  const grant = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!/^\S+@\S+\.\S+$/.test(email)) return setFormError('Enter a valid email address.');
    if (await apply(email.trim(), role)) setEmail('');
  };

  const revoke = async (s: StaffMember) => {
    if (await confirm({ title: `Remove ${s.fullName} from platform staff?`, message: 'They keep their account and any organization memberships; only the platform role is removed.', confirmLabel: 'Remove', tone: 'danger' })) await apply(s.email, null);
  };

  const columns: DataTableColumn<StaffMember>[] = [
    {
      key: 'person',
      header: 'Person',
      sortValue: (s) => s.fullName,
      render: (s) => (
        <div>
          <p className="font-medium">
            {s.fullName}
            {s.id === user?.id && <span className="ml-2 text-[0.75rem] text-secondary">(you)</span>}
          </p>
          <p className="text-[0.8125rem] text-secondary">{s.email}</p>
        </div>
      ),
    },
    { key: 'role', header: 'Platform role', render: (s) => (s.platformRole ? <Badge variant={s.platformRole === 'PLATFORM_SUPER_ADMIN' ? 'teal' : 'outline'}>{PLATFORM_ROLE_LABEL[s.platformRole]}</Badge> : null) },
    { key: 'status', header: 'Account', render: (s) => <Badge variant={s.isActive ? 'success' : 'neutral'} dot>{s.isActive ? 'Active' : 'Disabled'}</Badge> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (s) =>
        s.id === user?.id ? null : (
          <div className="flex justify-end">
            <ActionMenu
              label={`Actions for ${s.fullName}`}
              items={[
                ...ROLES.filter((r) => r !== s.platformRole).map((r) => ({ label: `Make ${PLATFORM_ROLE_LABEL[r]}`, icon: 'badge', onSelect: () => void apply(s.email, r) })),
                { label: 'Remove from platform staff', icon: 'person_remove', tone: 'danger' as const, onSelect: () => void revoke(s) },
              ]}
            />
          </div>
        ),
    },
  ];

  return (
    <>
      <PageHeader kicker="Platform console" title="Platform staff" description="People who administer the platform itself. None of these roles opens an organization’s elections, voters or ballots." />
      <Card>
        <CardHeader>
          <CardTitle kicker="Grant">Add or change a platform role</CardTitle>
        </CardHeader>
        <form onSubmit={grant} className="px-5 pb-5 grid gap-4 md:grid-cols-[1fr_16rem_auto] md:items-end">
          <Field label="Email of an existing account" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <SelectField label="Role" value={role} onChange={(e) => setRoleChoice(e.target.value as PlatformRole)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {PLATFORM_ROLE_LABEL[r]}
              </option>
            ))}
          </SelectField>
          <Button type="submit" loading={setRole.isPending} leftIcon="admin_panel_settings">
            Apply
          </Button>
          <p className="md:col-span-3 text-[0.8125rem] text-secondary">{ROLE_HELP[role]}. You cannot change your own role, and the platform always keeps one super admin.</p>
          <div className="md:col-span-3">
            <FormError message={formError} />
          </div>
        </form>
      </Card>
      <Card className="overflow-hidden">
        <DataTable columns={columns} rows={data?.staff ?? []} rowKey={(s) => s.id} label="Platform staff" emptyMessage="No platform staff." isLoading={isLoading} error={isError ? error : undefined} onRetry={() => refetch()} />
      </Card>
    </>
  );
}
