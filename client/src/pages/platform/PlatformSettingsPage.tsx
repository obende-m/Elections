import { useEffect, useState } from 'react';
import { Badge, Button, Card, CardHeader, CardTitle, ErrorState, Field, FormError, Icon, PageHeader, PageSkeleton, errorMessage, useToast } from '../../components/ui';
import { useAuth } from '../../features/auth/AuthContext';
import { usePlatformSettings, useUpdatePlatformSettings } from '../../features/platform/platformApi';

const TEXTAREA =
  'w-full min-h-[5rem] px-3.5 py-2.5 bg-surface-container-lowest border border-outline-variant rounded-lg text-[0.9375rem] ' +
  'hover:border-outline focus:border-primary focus:outline-none disabled:bg-surface-container-low disabled:text-secondary';

/** Platform-wide settings. Everyone in the console can read them; only super admins change them. */
export function PlatformSettingsPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const canEdit = user?.platformPermissions.includes('platform.settings.manage') ?? false;
  const { data, isLoading, isError, error, refetch } = usePlatformSettings();
  const update = useUpdatePlatformSettings();
  const s = data?.settings;

  const [registrationOpen, setRegistrationOpen] = useState(true);
  const [supportEmail, setSupportEmail] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!s) return;
    setRegistrationOpen(s.registrationOpen);
    setSupportEmail(s.supportEmail ?? '');
    setAnnouncement(s.announcement ?? '');
  }, [s]);

  if (isLoading) return <PageSkeleton rows={2} />;
  if (isError || !s) return <ErrorState message={errorMessage(error)} onRetry={() => void refetch()} />;

  const dirty = registrationOpen !== s.registrationOpen || supportEmail.trim() !== (s.supportEmail ?? '') || announcement.trim() !== (s.announcement ?? '');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (supportEmail.trim() && !/^\S+@\S+\.\S+$/.test(supportEmail.trim())) return setFormError('Enter a valid support email, or leave it empty.');
    try {
      await update.mutateAsync({ registrationOpen, supportEmail: supportEmail.trim() || null, announcement: announcement.trim() || null });
      toast({ title: 'Platform settings saved', variant: 'success' });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save.');
    }
  };

  return (
    <>
      <PageHeader kicker="Platform console" title="Settings" description="How the platform behaves for every organization. Changes are recorded in the platform audit." />
      {!canEdit && (
        <p className="flex items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-4 py-3 text-[0.875rem] text-on-surface-variant">
          <Icon name="lock" size={18} />
          Only platform super admins can change these settings.
        </p>
      )}
      <form onSubmit={save} className="space-y-6" noValidate>
        <fieldset disabled={!canEdit} className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle kicker="Onboarding">Organization registration</CardTitle>
              <Badge variant={s.registrationOpen && !s.registrationForcedClosed ? 'success' : 'neutral'} dot>
                {s.registrationOpen && !s.registrationForcedClosed ? 'Open' : 'Closed'}
              </Badge>
            </CardHeader>
            <div className="px-5 pb-5 space-y-3">
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" className="mt-1 h-4 w-4" checked={registrationOpen} onChange={(e) => setRegistrationOpen(e.target.checked)} />
                <span>
                  <span className="block font-medium">Organizations may register themselves</span>
                  <span className="block text-[0.8125rem] text-secondary">New registrations wait for approval in the queue. When closed, the public registration page is unavailable and only platform staff can create organizations.</span>
                </span>
              </label>
              {s.registrationForcedClosed && (
                <p className="text-[0.8125rem] text-warning">The server setting PUBLIC_REGISTRATION_ENABLED=false keeps registration closed whatever is chosen here.</p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle kicker="Communication">Support and announcements</CardTitle>
            </CardHeader>
            <div className="px-5 pb-5 space-y-5">
              <Field label="Support email" type="email" placeholder="support@your-platform.org" hint="Shown on the sign-in and registration pages so people know where to ask for help." value={supportEmail} onChange={(e) => setSupportEmail(e.target.value)} />
              <label className="block space-y-1.5">
                <span className="block text-[0.8125rem] font-medium text-on-surface-variant">Workspace announcement</span>
                <textarea className={TEXTAREA} maxLength={300} placeholder="e.g. Planned maintenance on Sunday 02:00–03:00 UTC." value={announcement} onChange={(e) => setAnnouncement(e.target.value)} />
                <span className="block text-[0.75rem] text-secondary">Shown at the top of every organization workspace until cleared. {300 - announcement.length} characters left.</span>
              </label>
            </div>
          </Card>
        </fieldset>

        <FormError message={formError} />
        {canEdit && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[0.8125rem] text-secondary">{s.updatedAt ? `Last changed ${new Date(s.updatedAt).toLocaleString()}${s.updatedBy ? ` by ${s.updatedBy}` : ''}.` : 'Never changed.'}</p>
            <Button type="submit" loading={update.isPending} disabled={!dirty}>
              Save settings
            </Button>
          </div>
        )}
      </form>
    </>
  );
}
