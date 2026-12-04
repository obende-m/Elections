import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button, Field, FormError, Icon, SelectField } from '../components/ui';
import { Brand } from '../components/Brand';
import { apiRequest } from '../lib/apiClient';
import { ORG_TYPE_LABEL, type OrganizationType } from '../features/platform/platformApi';

const schema = z.object({
  name: z.string().trim().min(2, 'Organization name is required').max(120),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,46}[a-z0-9]$/, '3-48 lowercase letters, digits and single hyphens'),
  type: z.enum(Object.keys(ORG_TYPE_LABEL) as [OrganizationType, ...OrganizationType[]]),
  description: z.string().trim().max(2000).optional(),
  contactEmail: z.string().trim().email('Enter a valid email address'),
  contactPhone: z.string().trim().max(40).optional(),
  registrationNumber: z.string().trim().max(80).optional(),
  timezone: z.string().trim().min(1),
  ownerName: z.string().trim().min(1, 'Your name is required').max(120),
  ownerEmail: z.string().trim().email('Enter a valid email address'),
  ownerPassword: z.string().min(12, 'At least 12 characters'),
});
type FormData = z.infer<typeof schema>;

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

/** Public organisation registration. Creates a PENDING organisation; platform staff approve it before anything works. */
export function RegisterOrganizationPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [done, setDone] = useState<{ name: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { register, handleSubmit, watch, setValue, formState: { errors, isSubmitting, dirtyFields } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { type: 'COMMUNITY_ASSOCIATION', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' },
  });
  const name = watch('name');

  useEffect(() => {
    apiRequest<{ enabled: boolean }>('/public/registration').then((r) => setEnabled(r.enabled), () => setEnabled(true));
  }, []);
  useEffect(() => {
    if (!dirtyFields.slug && name !== undefined) setValue('slug', slugify(name));
  }, [name, dirtyFields.slug, setValue]);

  const onSubmit = async (d: FormData) => {
    setSubmitError(null);
    try {
      const { organization } = await apiRequest<{ organization: { name: string } }>('/public/organizations/register', {
        method: 'POST',
        body: {
          name: d.name,
          slug: d.slug,
          type: d.type,
          contactEmail: d.contactEmail,
          timezone: d.timezone,
          ...(d.description ? { description: d.description } : {}),
          ...(d.contactPhone ? { contactPhone: d.contactPhone } : {}),
          ...(d.registrationNumber ? { registrationNumber: d.registrationNumber } : {}),
          owner: { email: d.ownerEmail, fullName: d.ownerName, password: d.ownerPassword },
        },
      });
      setDone({ name: organization.name });
    } catch (err) {
      setSubmitError(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
    }
  };

  return (
    <div className="min-h-[100dvh] bg-background">
      <header className="border-b border-outline-variant">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/admin/login" className="rounded-lg">
            <Brand subtitle="Election Management" markSize={30} />
          </Link>
          <Link to="/admin/login" className="text-[0.875rem] font-medium text-primary hover:underline">
            Sign in
          </Link>
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        {done ? (
          <section className="animate-rise rounded-2xl border border-outline-variant bg-surface-container-lowest px-6 py-14 text-center">
            <span className="mx-auto w-12 h-12 rounded-2xl bg-surface-container flex items-center justify-center mb-5">
              <Icon name="hourglass_top" size={22} />
            </span>
            <h1 className="font-serif text-headline-lg">{done.name} has been submitted</h1>
            <p className="mt-3 text-body-md text-secondary max-w-lg mx-auto">
              The platform team will review it. You can sign in now to see its status; elections, voters and members become available as soon as it is approved.
            </p>
            <Link to="/admin/login" className="mt-6 inline-flex">
              <Button>Go to sign in</Button>
            </Link>
          </section>
        ) : enabled === false ? (
          <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest px-6 py-14 text-center">
            <h1 className="font-serif text-headline-lg">Registration is closed</h1>
            <p className="mt-3 text-body-md text-secondary">New organizations are currently added by the platform team. Please contact them directly.</p>
          </section>
        ) : (
          <>
            <p className="eyebrow mb-3">Register your organization</p>
            <h1 className="font-serif text-headline-xl">Run your elections here</h1>
            <p className="mt-3 text-body-lg text-secondary max-w-2xl">
              Associations, schools, churches, alumni groups, unions and clubs each get their own private workspace. Your registration is reviewed by the platform team before it goes live.
            </p>
            <form className="mt-8 space-y-8" onSubmit={handleSubmit(onSubmit)} noValidate>
              <fieldset className="space-y-5">
                <legend className="eyebrow mb-4">The organization</legend>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field label="Organization name" error={errors.name?.message} {...register('name')} />
                  <Field label="Short identifier" hint="Lowercase, used in links. Cannot be changed later." error={errors.slug?.message} {...register('slug')} />
                  <SelectField label="Type" error={errors.type?.message} {...register('type')}>
                    {(Object.keys(ORG_TYPE_LABEL) as OrganizationType[]).map((t) => (
                      <option key={t} value={t}>
                        {ORG_TYPE_LABEL[t]}
                      </option>
                    ))}
                  </SelectField>
                  <Field label="Time zone" hint="Elections open and close in this time zone, e.g. Africa/Lagos" error={errors.timezone?.message} {...register('timezone')} />
                  <Field label="Contact email" type="email" error={errors.contactEmail?.message} {...register('contactEmail')} />
                  <Field label="Contact phone (optional)" error={errors.contactPhone?.message} {...register('contactPhone')} />
                  <Field label="Registration number (optional)" hint="e.g. CAC number" error={errors.registrationNumber?.message} {...register('registrationNumber')} />
                </div>
                <Field label="Short description (optional)" error={errors.description?.message} {...register('description')} />
              </fieldset>
              <fieldset className="space-y-5">
                <legend className="eyebrow mb-4">You, the first owner</legend>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field label="Your full name" error={errors.ownerName?.message} {...register('ownerName')} />
                  <Field label="Your email" type="email" error={errors.ownerEmail?.message} {...register('ownerEmail')} />
                  <Field label="Password" type="password" hint="At least 12 characters. If you already have an account, use its current password." error={errors.ownerPassword?.message} {...register('ownerPassword')} />
                </div>
              </fieldset>
              <FormError message={submitError} />
              <div className="flex justify-end">
                <Button type="submit" loading={isSubmitting} leftIcon="send">
                  Submit for review
                </Button>
              </div>
            </form>
          </>
        )}
      </main>
    </div>
  );
}
