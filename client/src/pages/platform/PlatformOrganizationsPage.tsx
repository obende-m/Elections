import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ActionMenu, Badge, Button, Card, DataTable, Field, FormError, Modal, PageHeader, SearchInput, SelectField, Tabs, useToast, type BadgeVariant, type DataTableColumn } from '../../components/ui';
import { useAuth } from '../../features/auth/AuthContext';
import type { OrganizationStatus } from '../../features/auth/types';
import {
  ORG_STATUS_LABEL,
  ORG_TYPE_LABEL,
  STATUS_ACTIONS,
  useCreateOrganization,
  usePlatformOrganization,
  usePlatformOrganizations,
  type OrganizationType,
  type PlatformOrganization,
} from '../../features/platform/platformApi';
import { useStatusAction } from '../../features/platform/useStatusAction';

const STATUS_VARIANT: Record<OrganizationStatus, BadgeVariant> = {
  PENDING_APPROVAL: 'warning',
  ACTIVE: 'success',
  SUSPENDED: 'error',
  REJECTED: 'neutral',
  ARCHIVED: 'neutral',
};

type Filter = 'ALL' | OrganizationStatus;

export function PlatformOrganizationsPage() {
  const { user } = useAuth();
  const canManage = user?.platformPermissions.includes('platform.organizations.manage') ?? false;
  const { data, isLoading, isError, error, refetch } = usePlatformOrganizations();
  const [filter, setFilter] = useState<Filter>('ALL');
  const [search, setSearch] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { request, modal } = useStatusAction();

  const all = data?.organizations ?? [];
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((o) => (filter === 'ALL' || o.status === filter) && (!q || o.name.toLowerCase().includes(q) || o.slug.includes(q) || (o.contactEmail ?? '').toLowerCase().includes(q)));
  }, [all, filter, search]);
  const count = (s: OrganizationStatus) => all.filter((o) => o.status === s).length;

  const columns: DataTableColumn<PlatformOrganization>[] = [
    {
      key: 'name',
      header: 'Organization',
      sortValue: (o) => o.name,
      render: (o) => (
        <button type="button" className="text-left min-w-0" onClick={() => setDetailId(o.id)}>
          <p className="font-medium hover:underline">{o.name}</p>
          <p className="text-[0.8125rem] text-secondary font-mono">{o.slug}</p>
        </button>
      ),
    },
    { key: 'type', header: 'Type', hideOnMobile: true, render: (o) => <span className="text-[0.875rem]">{ORG_TYPE_LABEL[o.type]}</span> },
    { key: 'status', header: 'Status', sortValue: (o) => o.status, render: (o) => <Badge variant={STATUS_VARIANT[o.status]} dot>{ORG_STATUS_LABEL[o.status]}</Badge> },
    { key: 'elections', header: 'Elections', align: 'right', sortValue: (o) => o.electionCount, render: (o) => <span className="tabular">{o.electionCount}</span> },
    { key: 'members', header: 'Members', align: 'right', hideOnMobile: true, sortValue: (o) => o.memberCount, render: (o) => <span className="tabular">{o.memberCount}</span> },
    { key: 'created', header: 'Created', hideOnMobile: true, sortValue: (o) => o.createdAt, render: (o) => <span className="text-secondary tabular">{new Date(o.createdAt).toLocaleDateString()}</span> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (o) => (
        <div className="flex justify-end">
          <ActionMenu
            label={`Actions for ${o.name}`}
            items={[
              { label: 'View details', icon: 'info', onSelect: () => setDetailId(o.id) },
              ...(canManage ? STATUS_ACTIONS[o.status].map((a) => ({ label: a.label, icon: a.icon, tone: a.danger ? ('danger' as const) : ('default' as const), onSelect: () => request(o, a) })) : []),
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        kicker="Platform console"
        title="Organizations"
        description="Every organization on the platform, its status and size. Approve registrations, suspend or reactivate organizations."
        actions={canManage ? <Button leftIcon="add_business" onClick={() => setCreateOpen(true)}>New organization</Button> : undefined}
      />
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <Tabs<Filter>
          label="Filter by status"
          value={filter}
          onChange={setFilter}
          items={[
            { value: 'ALL', label: 'All', count: all.length },
            { value: 'PENDING_APPROVAL', label: 'Pending', count: count('PENDING_APPROVAL') },
            { value: 'ACTIVE', label: 'Active', count: count('ACTIVE') },
            { value: 'SUSPENDED', label: 'Suspended', count: count('SUSPENDED') },
            { value: 'REJECTED', label: 'Rejected', count: count('REJECTED') },
            { value: 'ARCHIVED', label: 'Archived', count: count('ARCHIVED') },
          ]}
        />
        <SearchInput value={search} onChange={setSearch} placeholder="Search name, identifier or email…" className="md:w-80" />
      </div>
      <Card className="overflow-hidden">
        <DataTable columns={columns} rows={rows} rowKey={(o) => o.id} label="Organizations" emptyMessage="No organizations match." isLoading={isLoading} error={isError ? error : undefined} onRetry={() => refetch()} />
      </Card>
      <OrganizationDrawer id={detailId} onClose={() => setDetailId(null)} canManage={canManage} onAction={request} />
      <CreateOrganizationModal open={createOpen} onClose={() => setCreateOpen(false)} />
      {modal}
    </>
  );
}

function OrganizationDrawer({ id, onClose, canManage, onAction }: { id: string | null; onClose: () => void; canManage: boolean; onAction: ReturnType<typeof useStatusAction>['request'] }) {
  const { data, isLoading } = usePlatformOrganization(id);
  const org = data?.organization;
  return (
    <Modal open={id !== null} onClose={onClose} variant="drawer" size="lg" title={org?.name ?? 'Organization'} description={org ? `${ORG_TYPE_LABEL[org.type as OrganizationType]} · ${org.slug}` : undefined}>
      {isLoading || !data || !org ? (
        <p className="text-secondary">Loading…</p>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={STATUS_VARIANT[org.status]} dot>
              {ORG_STATUS_LABEL[org.status]}
            </Badge>
            {org.suspensionReason && <span className="text-[0.8125rem] text-secondary">Reason: {org.suspensionReason}</span>}
          </div>
          {canManage && STATUS_ACTIONS[org.status].length > 0 && (
            <div className="flex flex-wrap gap-2">
              {STATUS_ACTIONS[org.status].map((a) => (
                <Button key={a.to} size="sm" variant={a.danger ? 'secondary' : 'primary'} leftIcon={a.icon} onClick={() => onAction(org, a)}>
                  {a.label}
                </Button>
              ))}
            </div>
          )}
          <dl className="grid grid-cols-2 gap-4 text-[0.875rem]">
            {[
              ['Elections', String(data.counts.elections)],
              ['Members', String(data.counts.members)],
              ['Contact email', org.contactEmail ?? '—'],
              ['Contact phone', org.contactPhone ?? '—'],
              ['Registration no.', org.registrationNumber ?? '—'],
              ['Time zone', org.timezone],
              ['Plan', data.plan ? `${data.plan.name}${data.plan.isDefault ? ' (default; billing not enabled)' : ` · ${data.plan.status.toLowerCase()}`}` : '—'],
              ['Email sending', data.emailMode === 'OWN_RESEND' ? 'Own Resend account' : 'Platform email'],
              ['Created', new Date(org.createdAt).toLocaleString()],
              ['Approved', org.approvedAt ? new Date(org.approvedAt).toLocaleString() : '—'],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="eyebrow !text-[0.625rem]">{k}</dt>
                <dd className="mt-1 break-words">{v}</dd>
              </div>
            ))}
          </dl>
          {org.description && <p className="text-[0.875rem] text-on-surface-variant">{org.description}</p>}
          <section>
            <h3 className="eyebrow mb-2">Owners</h3>
            <ul className="space-y-1.5 text-[0.875rem]">
              {data.owners.map((o) => (
                <li key={o.email}>
                  {o.fullName} · <span className="text-secondary">{o.email}</span>
                  {o.status !== 'ACTIVE' && <span className="text-secondary"> (suspended)</span>}
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3 className="eyebrow mb-2">Platform history</h3>
            {data.history.length === 0 ? (
              <p className="text-[0.875rem] text-secondary">No platform actions yet.</p>
            ) : (
              <ol className="space-y-2 text-[0.8125rem]">
                {data.history.map((h) => (
                  <li key={h.id} className="flex flex-col">
                    <span className="font-medium">{h.action.replace('ORGANIZATION_', '').toLowerCase()}</span>
                    <span className="text-secondary">
                      {new Date(h.timestamp).toLocaleString()} · {h.actorName ?? 'system'}
                      {h.metadata?.reason ? ` · “${h.metadata.reason}”` : ''}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
          <p className="text-[0.75rem] text-secondary">The platform sees counts and contacts only. Elections, voters and ballots stay inside the organization.</p>
        </div>
      )}
    </Modal>
  );
}

const createSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(120),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,46}[a-z0-9]$/, '3-48 lowercase letters, digits and single hyphens'),
  type: z.enum(Object.keys(ORG_TYPE_LABEL) as [OrganizationType, ...OrganizationType[]]),
  contactEmail: z.string().trim().email('Enter a valid email').optional().or(z.literal('')),
  timezone: z.string().trim().min(1),
  ownerEmail: z.string().trim().email('Enter the owner’s email'),
  ownerName: z.string().trim().max(120).optional(),
  ownerPassword: z.string().optional().refine((v) => !v || v.length >= 12, 'At least 12 characters'),
});
type CreateForm = z.infer<typeof createSchema>;

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

function CreateOrganizationModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateOrganization();
  const { toast } = useToast();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { register, handleSubmit, reset, watch, setValue, formState: { errors, isSubmitting, dirtyFields } } = useForm<CreateForm>({ resolver: zodResolver(createSchema) });
  const name = watch('name');

  useEffect(() => {
    if (open) {
      reset({ name: '', slug: '', type: 'OTHER', contactEmail: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', ownerEmail: '', ownerName: '', ownerPassword: '' });
      setSubmitError(null);
    }
  }, [open, reset]);
  useEffect(() => {
    if (!dirtyFields.slug && name !== undefined) setValue('slug', slugify(name));
  }, [name, dirtyFields.slug, setValue]);

  const onSubmit = async (d: CreateForm) => {
    setSubmitError(null);
    try {
      const { organization } = await create.mutateAsync({
        name: d.name,
        slug: d.slug,
        type: d.type,
        timezone: d.timezone,
        ...(d.contactEmail ? { contactEmail: d.contactEmail } : {}),
        owner: { email: d.ownerEmail, ...(d.ownerName ? { fullName: d.ownerName } : {}), ...(d.ownerPassword ? { password: d.ownerPassword } : {}) },
      });
      toast({ title: `${organization.name} created`, description: 'It is active; its owner can sign in now.', variant: 'success' });
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : 'Something went wrong.');
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New organization" description="Created by the platform, so it is approved immediately." size="lg">
      <form className="space-y-5" onSubmit={handleSubmit(onSubmit)} noValidate>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Name" error={errors.name?.message} {...register('name')} />
          <Field label="Identifier" hint="Used in links; cannot be changed later." error={errors.slug?.message} {...register('slug')} />
          <SelectField label="Type" error={errors.type?.message} {...register('type')}>
            {(Object.keys(ORG_TYPE_LABEL) as OrganizationType[]).map((t) => (
              <option key={t} value={t}>
                {ORG_TYPE_LABEL[t]}
              </option>
            ))}
          </SelectField>
          <Field label="Time zone" hint="e.g. Africa/Lagos" error={errors.timezone?.message} {...register('timezone')} />
          <Field label="Contact email (optional)" type="email" error={errors.contactEmail?.message} {...register('contactEmail')} />
        </div>
        <fieldset className="rounded-xl border border-outline-variant p-4 space-y-4">
          <legend className="px-1 eyebrow">First owner</legend>
          <Field label="Owner email" type="email" error={errors.ownerEmail?.message} {...register('ownerEmail')} />
          <p className="text-[0.8125rem] text-secondary">If they have no account yet, also give a name and an initial password. An existing account is linked unchanged.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Owner full name" error={errors.ownerName?.message} {...register('ownerName')} />
            <Field label="Initial password" type="password" error={errors.ownerPassword?.message} {...register('ownerPassword')} />
          </div>
        </fieldset>
        <FormError message={submitError} />
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={isSubmitting}>
            Create organization
          </Button>
        </div>
      </form>
    </Modal>
  );
}
