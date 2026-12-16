import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, CardHeader, CardTitle, ErrorState, Field, Icon, PageHeader, PageSkeleton, useConfirm, useToast } from '../../components/ui';
import { cn } from '../../lib/cn';
import { ORG_ROLE_LABEL } from '../../features/auth/types';
import { BrandMark } from '../../components/Brand';
import { EmailSettingsCard } from '../../features/organization/EmailSettingsCard';
import { useWorkspace, useWorkspaceLink } from '../../features/workspace/WorkspaceContext';
import { useOrganizationProfile, useRemoveLogo, useUpdateOrganization, useUploadLogo, type OrganizationProfile, type OrganizationUpdate } from '../../features/organization/organizationApi';

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

type FormState = Required<{ [K in keyof OrganizationUpdate]: string }>;

function toForm(o: OrganizationProfile): FormState {
  return {
    name: o.name,
    description: o.description ?? '',
    contactEmail: o.contactEmail ?? '',
    contactPhone: o.contactPhone ?? '',
    website: o.website ?? '',
    address: o.address ?? '',
    registrationNumber: o.registrationNumber ?? '',
    timezone: o.timezone,
    defaultCountryCode: o.defaultCountryCode ?? '',
  };
}

function timeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    zones = [];
  }
  return zones.includes(current) ? zones : [current, ...zones];
}

const TEXTAREA =
  'w-full min-h-[6rem] px-3.5 py-2.5 bg-surface-container-lowest border border-outline-variant rounded-lg text-[0.9375rem] ' +
  'hover:border-outline focus:border-primary focus:shadow-[0_0_0_3px_rgb(15_76_69/0.14)] focus:outline-none disabled:bg-surface-container-low disabled:text-secondary';
const SELECT =
  'w-full h-11 px-3 bg-surface-container-lowest border border-outline-variant rounded-lg text-[0.9375rem] hover:border-outline focus:border-primary focus:outline-none disabled:bg-surface-container-low disabled:text-secondary';

type Tab = 'profile' | 'email' | 'workspace';

/**
 * Organisation settings: the public profile (name, logo, contacts voters and report readers see), how
 * voting links are emailed, and the workspace itself (address, status, plan).
 */
export function OrganizationPage() {
  const { toast } = useToast();
  const confirm = useConfirm();
  const { can, organization: membership } = useWorkspace();
  const link = useWorkspaceLink();
  const canEdit = can('org.settings.manage');
  const [params, setParams] = useSearchParams();
  const tabs: { id: Tab; label: string }[] = [
    { id: 'profile', label: 'Profile' },
    ...(canEdit ? [{ id: 'email' as const, label: 'Email' }] : []),
    { id: 'workspace', label: 'Workspace' },
  ];
  const requested = params.get('tab') as Tab | null;
  const tab: Tab = tabs.some((t) => t.id === requested) ? requested! : 'profile';
  const { data, isLoading, isError, refetch, isFetching } = useOrganizationProfile();
  const org = data?.organization;
  const update = useUpdateOrganization();
  const upload = useUploadLogo();
  const removeLogo = useRemoveLogo();
  const fileInput = useRef<HTMLInputElement>(null);

  const [form, setForm] = useState<FormState | null>(null);
  // Load the form once per organisation; a logo change must not discard unsaved edits.
  useEffect(() => {
    if (org) setForm(toForm(org));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org?.id]);
  const zones = useMemo(() => timeZones(org?.timezone ?? 'UTC'), [org?.timezone]);

  if (isLoading || (!form && !isError)) return <PageSkeleton rows={3} />;
  if (isError || !org || !form) return <ErrorState onRetry={() => refetch()} retrying={isFetching} />;

  const original = toForm(org);
  const changes = (Object.keys(form) as (keyof FormState)[]).filter((k) => form[k].trim() !== original[k].trim());
  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (changes.length === 0) return;
    if (form.name.trim().length < 2) return toast({ title: 'The organisation needs a name', variant: 'error' });
    const body: OrganizationUpdate = {};
    for (const k of changes) (body as Record<string, string | null>)[k] = form[k].trim() === '' && k !== 'name' && k !== 'timezone' ? null : form[k].trim();
    try {
      const { organization } = await update.mutateAsync(body);
      setForm(toForm(organization));
      toast({ title: 'Organisation details saved', variant: 'success' });
    } catch (err) {
      toast({ title: 'Could not save', description: err instanceof Error ? err.message : undefined, variant: 'error' });
    }
  };

  const onPickLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!LOGO_TYPES.includes(file.type)) return toast({ title: 'Use a PNG, JPG or WEBP image', variant: 'error' });
    if (file.size > LOGO_MAX_BYTES) return toast({ title: 'The logo must be 2 MB or smaller', variant: 'error' });
    try {
      await upload.mutateAsync(file);
      toast({ title: 'Logo updated', description: 'Voter screens, reports and this workspace now use it.', variant: 'success' });
    } catch (err) {
      toast({ title: 'Could not upload the logo', description: err instanceof Error ? err.message : undefined, variant: 'error' });
    }
  };

  const onRemoveLogo = async () => {
    if (!(await confirm({ title: 'Remove the logo?', message: 'Voter screens and new reports will show the organisation name without a logo.', confirmLabel: 'Remove', tone: 'danger' }))) return;
    try {
      await removeLogo.mutateAsync();
      toast({ title: 'Logo removed', variant: 'success' });
    } catch (err) {
      toast({ title: 'Could not remove the logo', description: err instanceof Error ? err.message : undefined, variant: 'error' });
    }
  };

  return (
    <div className="space-y-8">
      <PageHeader kicker="Administration" title="Organisation settings" description="Your organisation’s profile, how voting links are emailed, and the workspace itself." />

      <div role="tablist" aria-label="Organisation settings" className="flex gap-1 border-b border-outline-variant -mt-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setParams(t.id === 'profile' ? {} : { tab: t.id }, { replace: true })}
            className={cn('h-10 px-4 -mb-px border-b-2 text-[0.875rem] font-medium transition-colors', tab === t.id ? 'border-primary text-on-background' : 'border-transparent text-secondary hover:text-on-background')}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'email' && <EmailSettingsCard />}

      {tab === 'workspace' && (
        <Card>
          <CardHeader>
            <CardTitle kicker="Workspace">About this workspace</CardTitle>
          </CardHeader>
          <dl className="grid gap-5 px-5 pb-5 sm:grid-cols-2 sm:px-6 text-[0.875rem]">
            <div className="sm:col-span-2">
              <dt className="eyebrow !text-[0.625rem]">Workspace address</dt>
              <dd className="mt-1 font-mono break-all">{`${window.location.origin}${link('dashboard').replace(/\/dashboard$/, '')}`}</dd>
              <dd className="mt-1 text-[0.75rem] text-secondary">Members sign in and land here. The identifier ({org.slug}) is managed by the platform team.</dd>
            </div>
            <div>
              <dt className="eyebrow !text-[0.625rem]">Status</dt>
              <dd className="mt-1">
                <Badge variant={org.status === 'ACTIVE' ? 'success' : 'warning'} dot>
                  {org.status === 'ACTIVE' ? 'Active' : org.status.replace(/_/g, ' ').toLowerCase()}
                </Badge>
              </dd>
            </div>
            <div>
              <dt className="eyebrow !text-[0.625rem]">Your role</dt>
              <dd className="mt-1">{ORG_ROLE_LABEL[membership.role]}</dd>
            </div>
            <div>
              <dt className="eyebrow !text-[0.625rem]">Plan</dt>
              <dd className="mt-1">{data?.plan ? `${data.plan.name}${data.plan.isDefault ? '' : ` (${data.plan.status.toLowerCase()})`}` : '—'}</dd>
              <dd className="mt-1 text-[0.75rem] text-secondary">Billing is not enabled; every feature is available.</dd>
            </div>
            <div>
              <dt className="eyebrow !text-[0.625rem]">Created</dt>
              <dd className="mt-1">{new Date(org.createdAt).toLocaleDateString()}</dd>
            </div>
            <div className="sm:col-span-2 flex flex-wrap gap-2 border-t border-outline-variant pt-5">
              <Link to={link('members')} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-outline-variant text-[0.8125rem] font-medium hover:border-outline">
                <Icon name="manage_accounts" size={15} /> Members & committee
              </Link>
              <Link to={link('audit')} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-outline-variant text-[0.8125rem] font-medium hover:border-outline">
                <Icon name="security" size={15} /> Audit trail
              </Link>
            </div>
          </dl>
        </Card>
      )}

      {tab === 'profile' && !canEdit && (
        <p className="flex items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-4 py-3 text-[0.875rem] text-on-surface-variant">
          <Icon name="lock" size={18} />
          Only organisation owners and admins can change these details.
        </p>
      )}

      {tab === 'profile' && (
      <>
      <Card>
        <CardHeader>
          <CardTitle kicker="Branding">Logo</CardTitle>
        </CardHeader>
        <div className="flex flex-col gap-5 px-5 py-5 sm:flex-row sm:items-center sm:px-6">
          <BrandMark size={88} logoUrl={org.logoUrl} />
          <div className="min-w-0 flex-1 space-y-3">
            <p className="text-[0.875rem] text-on-surface-variant">
              Shown on voter screens, in this workspace and on results and audit PDFs. A square PNG, JPG or WEBP up to 2 MB works best; it is shown in a circle.
            </p>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <input ref={fileInput} type="file" accept={LOGO_TYPES.join(',')} className="sr-only" onChange={onPickLogo} aria-label="Choose a logo image" />
                <Button size="sm" leftIcon="upload" loading={upload.isPending} onClick={() => fileInput.current?.click()}>
                  {org.logoUrl ? 'Replace logo' : 'Upload logo'}
                </Button>
                {org.logoUrl && (
                  <Button size="sm" variant="ghost" leftIcon="delete" loading={removeLogo.isPending} onClick={onRemoveLogo}>
                    Remove
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle kicker="Details">About the organisation</CardTitle>
        </CardHeader>
        <form onSubmit={save} className="space-y-5 px-5 py-5 sm:px-6" noValidate>
          <fieldset disabled={!canEdit} className="grid gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label="Name" value={form.name} onChange={set('name')} maxLength={120} required />
            </div>
            <label className="block sm:col-span-2 space-y-1.5">
              <span className="block text-[0.8125rem] font-medium text-on-surface-variant">Description</span>
              <textarea className={TEXTAREA} value={form.description} onChange={set('description')} maxLength={2000} />
            </label>
            <Field label="Contact email" type="email" value={form.contactEmail} onChange={set('contactEmail')} />
            <Field label="Contact phone" type="tel" value={form.contactPhone} onChange={set('contactPhone')} maxLength={40} />
            <Field label="Website" type="url" placeholder="https://" value={form.website} onChange={set('website')} />
            <Field label="Registration number" value={form.registrationNumber} onChange={set('registrationNumber')} maxLength={80} />
            <div className="sm:col-span-2">
              <Field label="Address" value={form.address} onChange={set('address')} maxLength={300} />
            </div>
            <label className="block space-y-1.5">
              <span className="block text-[0.8125rem] font-medium text-on-surface-variant">Time zone</span>
              <select className={SELECT} value={form.timezone} onChange={set('timezone')}>
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
              <span className="block text-[0.75rem] text-secondary">Schedules, messages and reports use this time zone.</span>
            </label>
            <Field label="Default country calling code" hint="Used for voter phone numbers written without a country code, e.g. 234. Numbers in other countries are entered with their own code (+44…)." inputMode="numeric" value={form.defaultCountryCode} onChange={set('defaultCountryCode')} maxLength={4} />
          </fieldset>
          {canEdit && (
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-outline-variant pt-5">
              {changes.length > 0 && (
                <Button type="button" variant="ghost" onClick={() => setForm(original)}>
                  Discard changes
                </Button>
              )}
              <Button type="submit" loading={update.isPending} disabled={changes.length === 0}>
                Save details
              </Button>
            </div>
          )}
        </form>
      </Card>

      <p className="text-[0.8125rem] text-secondary">
        The organisation's web address (<span className="font-mono">{org.slug}</span>), type and approval status are managed by the platform team.
      </p>
      </>
      )}
    </div>
  );
}
