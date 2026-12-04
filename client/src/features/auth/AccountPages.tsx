import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Button, Field, FormError, Icon } from '../../components/ui';
import { Brand, BrandMark } from '../../components/Brand';
import { ApiError, apiRequest } from '../../lib/apiClient';
import { authApi } from './authApi';
import { useAuth } from './AuthContext';

/**
 * Pages reached from an emailed link: password reset and member invitations, plus "forgot password".
 * One-time links carry their secret after '#'. Browsers never send that part to any server, and it is
 * removed from the address bar (and history) as soon as the page has read it.
 */
function useFragmentSecret(): string | null {
  const [secret] = useState(() => {
    const value = window.location.hash.replace(/^#/, '').trim();
    return /^[A-Za-z0-9_-]{20,200}$/.test(value) ? value : null;
  });
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }, []);
  return secret;
}

function AccountShell({ eyebrow, title, intro, children }: { eyebrow: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-[100dvh] flex flex-col bg-background">
      <header className="px-6 h-16 flex items-center border-b border-outline-variant">
        <Link to="/admin/login" className="rounded-lg">
          <Brand subtitle="Election Management" />
        </Link>
      </header>
      <main className="flex-1 flex items-start sm:items-center justify-center px-4 sm:px-6 py-10">
        <div className="w-full max-w-md animate-rise">
          <p className="eyebrow mb-3">{eyebrow}</p>
          <h1 className="font-serif text-headline-xl">{title}</h1>
          {intro && <div className="mt-2 text-body-md text-secondary">{intro}</div>}
          <div className="mt-8">{children}</div>
        </div>
      </main>
    </div>
  );
}

function Notice({ icon, tone = 'neutral', children }: { icon: string; tone?: 'neutral' | 'success' | 'error'; children: ReactNode }) {
  const color = tone === 'success' ? 'text-success' : tone === 'error' ? 'text-error' : 'text-secondary';
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className="flex gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 text-[0.9375rem]">
      <Icon name={icon} size={20} className={`mt-0.5 shrink-0 ${color}`} />
      <div>{children}</div>
    </div>
  );
}

const message = (err: unknown) => (err instanceof ApiError ? err.message : 'Unable to reach the server. Please try again.');

// ---- Forgot password ---------------------------------------------------------------------------------

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const send = useMutation({ mutationFn: (value: string) => authApi.forgotPassword(value) });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Enter a valid email address.');
    await send.mutateAsync(email.trim()).catch((err) => setError(message(err)));
  };

  return (
    <AccountShell eyebrow="Admin portal" title="Forgot your password?" intro="Enter your email and we will send you a link to choose a new one.">
      {send.isSuccess ? (
        <Notice icon="mark_email_read" tone="success">
          If an account exists for <strong>{email.trim()}</strong>, a reset link is on its way. It works once and expires in an hour. Check your spam folder if it does not arrive.
        </Notice>
      ) : (
        <form className="space-y-5" onSubmit={submit} noValidate>
          <Field label="Email address" icon="mail" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <FormError message={error} />
          <Button type="submit" size="lg" fullWidth loading={send.isPending}>
            Send reset link
          </Button>
        </form>
      )}
      <p className="mt-8 pt-6 border-t border-outline-variant text-[0.8125rem] text-secondary">
        No email arriving? An owner or admin of your organization can also reset your password from Members &amp; committee.
      </p>
      <Link to="/admin/login" className="mt-4 inline-block text-[0.8125rem] font-medium text-primary hover:underline underline-offset-4">
        ← Back to sign in
      </Link>
    </AccountShell>
  );
}

// ---- Reset password (from the emailed link) -----------------------------------------------------------

export function ResetPasswordPage() {
  const secret = useFragmentSecret();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reset = useMutation({ mutationFn: () => authApi.resetPassword(secret!, password) });

  if (!secret) {
    return (
      <AccountShell eyebrow="Admin portal" title="This link is incomplete">
        <Notice icon="link_off" tone="error">Open the link from the email exactly as it was sent, or ask for a new one.</Notice>
        <Link to="/admin/forgot-password" className="mt-6 inline-block font-medium text-primary hover:underline">Send me a new link →</Link>
      </AccountShell>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 12) return setError('Use at least 12 characters.');
    if (password !== confirm) return setError('The two passwords do not match.');
    await reset.mutateAsync().catch((err) => setError(message(err)));
  };

  return (
    <AccountShell eyebrow="Admin portal" title="Choose a new password">
      {reset.isSuccess ? (
        <>
          <Notice icon="check_circle" tone="success">Your password has been changed. You can sign in with it now.</Notice>
          <Link to="/admin/login" className="mt-6 inline-block font-medium text-primary hover:underline">Sign in →</Link>
        </>
      ) : (
        <form className="space-y-5" onSubmit={submit} noValidate>
          <Field label="New password" icon="lock" type="password" autoComplete="new-password" hint="At least 12 characters." value={password} onChange={(e) => setPassword(e.target.value)} />
          <Field label="Repeat it" icon="lock" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <FormError message={error} />
          <Button type="submit" size="lg" fullWidth loading={reset.isPending}>
            Save new password
          </Button>
        </form>
      )}
    </AccountShell>
  );
}

// ---- Accept an invitation ----------------------------------------------------------------------------

interface InvitationPreview {
  organization: { name: string; logoUrl: string | null };
  role: string;
  roleLabel: string;
  email: string;
  accountExists: boolean;
  expiresAt: string;
}

export function InvitePage() {
  const secret = useFragmentSecret();
  const { login } = useAuth();
  const navigate = useNavigate();
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);

  const preview = useQuery({
    queryKey: ['invitation-preview'],
    queryFn: () => apiRequest<InvitationPreview>('/public/invitations/preview', { method: 'POST', body: { token: secret } }),
    enabled: Boolean(secret),
    retry: false,
    staleTime: Infinity,
  });
  const accept = useMutation({
    mutationFn: () => apiRequest<{ email: string }>('/public/invitations/accept', { method: 'POST', body: { token: secret, password, ...(preview.data?.accountExists ? {} : { fullName: fullName.trim() }) } }),
  });

  if (!secret) {
    return (
      <AccountShell eyebrow="Invitation" title="This link is incomplete">
        <Notice icon="link_off" tone="error">Open the invitation link from the email exactly as it was sent. If it still does not work, ask the organisation to send it again.</Notice>
      </AccountShell>
    );
  }
  if (preview.isLoading) {
    return (
      <AccountShell eyebrow="Invitation" title="Checking your invitation…">
        <p className="text-secondary">One moment.</p>
      </AccountShell>
    );
  }
  if (preview.isError || !preview.data) {
    return (
      <AccountShell eyebrow="Invitation" title="This invitation can’t be used">
        <Notice icon="event_busy" tone="error">{message(preview.error)}</Notice>
        <Link to="/admin/login" className="mt-6 inline-block font-medium text-primary hover:underline">Go to sign in →</Link>
      </AccountShell>
    );
  }

  const inv = preview.data;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!inv.accountExists) {
      if (!fullName.trim()) return setError('Enter your full name.');
      if (password.length < 12) return setError('Use at least 12 characters for your password.');
      if (password !== confirm) return setError('The two passwords do not match.');
    } else if (!password) {
      return setError('Enter the password of your existing account.');
    }
    try {
      const { email } = await accept.mutateAsync();
      await login(email, password);
      navigate('/admin/dashboard', { replace: true });
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <AccountShell
      eyebrow="Invitation"
      title={`Join ${inv.organization.name}`}
      intro={
        <>
          You have been invited as <strong className="text-on-background">{inv.roleLabel}</strong>. The invitation is for <strong className="text-on-background break-all">{inv.email}</strong>.
        </>
      }
    >
      <div className="mb-6 flex items-center gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <BrandMark size={44} logoUrl={inv.organization.logoUrl} />
        <div className="min-w-0">
          <p className="font-medium truncate">{inv.organization.name}</p>
          <p className="text-[0.8125rem] text-secondary">Expires {new Date(inv.expiresAt).toLocaleDateString()}</p>
        </div>
      </div>
      <form className="space-y-5" onSubmit={submit} noValidate>
        {inv.accountExists ? (
          <>
            <p className="text-[0.9375rem] text-on-surface-variant">You already have an account with this email. Confirm it with your current password to accept.</p>
            <Field label="Your current password" icon="lock" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <Link to="/admin/forgot-password" className="block text-[0.8125rem] font-medium text-primary hover:underline">Forgot it? Reset your password first →</Link>
          </>
        ) : (
          <>
            <Field label="Full name" icon="person" autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
            <Field label="Choose a password" icon="lock" type="password" autoComplete="new-password" hint="At least 12 characters. Only you will know it." value={password} onChange={(e) => setPassword(e.target.value)} />
            <Field label="Repeat it" icon="lock" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </>
        )}
        <FormError message={error} />
        <Button type="submit" size="lg" fullWidth loading={accept.isPending} rightIcon="arrow_forward">
          {inv.accountExists ? 'Accept and sign in' : 'Create account and join'}
        </Button>
      </form>
    </AccountShell>
  );
}
