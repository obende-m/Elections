import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, Icon, useToast } from '../../components/ui';
import { VoterShell } from '../../components/voter/VoterChrome';
import { ApiError } from '../../lib/apiClient';
import { votingApi } from '../../features/voting/votingApi';
import { currentGrant, useVotingSession } from '../../features/voting/VotingSessionContext';
import { VotingLinkRequiredNotice } from './VotingLinkRequiredNotice';
import { safeInternalPath } from '../../lib/safePath';

/**
 * Phone verification step (only when the election requires it). The code goes to the phone number on the
 * voter roll; the voter can't choose another number. Confirming it unlocks the ballot for this link only.
 */
export function OtpPage() {
  const { session, ballotGrant, setBallotGrant, setBallot, clearSession } = useVotingSession();
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(session?.otpPhone ?? null);
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [message, setMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const autoSent = useRef(false);
  const returnTo = safeInternalPath((location.state as { returnTo?: string } | null)?.returnTo, '') || undefined;

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const send = async () => {
    if (!session || sending || cooldown > 0) return;
    setSending(true);
    setMessage(null);
    try {
      const r = await votingApi.sendCode(session.token);
      setSentTo(r.sentTo);
      setCooldown(r.resendInSeconds);
      setMessage({ tone: 'info', text: `We sent a 6-digit code to ${r.sentTo ?? 'your phone'}. It expires in ${Math.round(r.expiresInSeconds / 60)} minutes.` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429 && err.code === 'OTP_COOLDOWN') {
        setCooldown(30);
      }
      if (err instanceof ApiError && (err.status === 410 || (err.status === 409 && err.code !== 'NO_PHONE'))) {
        clearSession();
        navigate('/vote/closed', { state: { reason: err.message } });
        return;
      }
      setMessage({ tone: 'error', text: err instanceof ApiError ? err.message : 'We could not send a code. Please try again.' });
    } finally {
      setSending(false);
    }
  };

  // Send the first code automatically when the voter arrives (they came here to get one).
  useEffect(() => {
    if (!session || autoSent.current) return;
    if (currentGrant(ballotGrant)) return;
    autoSent.current = true;
    void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  if (!session) return <VotingLinkRequiredNotice />;

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return setMessage({ tone: 'error', text: 'Enter the 6 digits from the text message.' });
    setVerifying(true);
    setMessage(null);
    try {
      const { grant, expiresInSeconds } = await votingApi.verifyCode(session.token, code);
      setBallotGrant({ value: grant, expiresAt: Date.now() + expiresInSeconds * 1000 });
      if (returnTo) {
        navigate(returnTo, { replace: true });
        return;
      }
      const fetched = await votingApi.getBallot(session.token, grant);
      if (fetched.positions.length === 0) {
        setMessage({ tone: 'error', text: 'The ballot is not ready yet. Please try again later.' });
        return;
      }
      setBallot(fetched);
      toast({ title: 'Phone verified', variant: 'success' });
      navigate(`/vote/select/${fetched.positions[0].id}`, { replace: true });
    } catch (err) {
      setCode('');
      setMessage({ tone: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <VoterShell step="verify">
      <div className="animate-rise max-w-md">
        <span className="w-14 h-14 rounded-2xl bg-primary-soft text-primary flex items-center justify-center mb-8">
          <Icon name="sms" size={26} />
        </span>
        <p className="eyebrow mb-3">Step 2 of 4 · Confirm your phone</p>
        <h1 className="font-serif text-headline-xl">Enter the code we texted you</h1>
        <p className="mt-4 text-body-lg text-secondary">
          This election asks every voter to confirm the phone number on the voter roll{sentTo ? ` (${sentTo})` : ''}. It keeps your vote safe even if someone else sees your link.
        </p>

        <form onSubmit={verify} className="mt-8 space-y-4" noValidate>
          <label className="block">
            <span className="block text-[0.875rem] font-medium mb-1.5">6-digit code</span>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              aria-describedby="otp-help"
              className="w-full h-14 rounded-xl border border-outline-variant bg-surface-container-lowest px-4 text-center font-mono text-[1.75rem] tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </label>
          {message && (
            <p role={message.tone === 'error' ? 'alert' : 'status'} className={`text-[0.9375rem] ${message.tone === 'error' ? 'text-error' : 'text-on-surface-variant'}`}>
              {message.text}
            </p>
          )}
          <Button type="submit" size="lg" className="w-full" loading={verifying} disabled={code.length !== 6}>
            Verify and open my ballot
          </Button>
        </form>

        <div id="otp-help" className="mt-6 flex flex-wrap items-center gap-3 text-[0.875rem] text-secondary">
          <button type="button" onClick={send} disabled={sending || cooldown > 0} className="font-medium text-primary disabled:text-secondary disabled:cursor-not-allowed">
            {cooldown > 0 ? `Send a new code in ${cooldown}s` : sending ? 'Sending…' : 'Send a new code'}
          </button>
          <span aria-hidden="true">·</span>
          <span>Wrong number? Contact your electoral committee; the number cannot be changed here.</span>
        </div>
      </div>
    </VoterShell>
  );
}
