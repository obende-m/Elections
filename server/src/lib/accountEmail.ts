import type { OrgRole } from '@prisma/client';
import { providerFor, type EmailMessage } from './messaging';

/**
 * Emails about accounts: member invitations, password resets, and an organisation's approval or
 * rejection. They go through the configured EMAIL provider (D-009). Their content, which can carry a
 * one-time link, is handed to the provider only and never logged or stored.
 *
 * One-time links put their secret in the URL fragment (`#...`). Browsers never send the fragment to a
 * server, so it cannot appear in a host's access logs or in a Referer header; the page posts it to the API.
 */

export function emailAvailable(): boolean {
  return Boolean(providerFor('EMAIL')?.sendEmail);
}

/** Sends one account email. Throws when email is not set up or the provider refuses it. */
export async function sendAccountEmail(to: string, message: EmailMessage): Promise<void> {
  const provider = providerFor('EMAIL');
  if (!provider?.sendEmail) throw new Error('EMAIL_NOT_CONFIGURED');
  await provider.sendEmail(to, message);
}

/** The web app's address for a path, e.g. appUrl('/invite') (CLIENT_URL; must be set in production). */
export function appUrl(path: string): string {
  return `${(process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '')}${path}`;
}

export const ROLE_LABEL: Record<OrgRole, string> = {
  ORG_OWNER: 'Owner',
  ORG_ADMIN: 'Administrator',
  COMMITTEE_CHAIR: 'Committee chair',
  COMMITTEE_MEMBER: 'Committee member',
  ELECTION_OFFICER: 'Election officer',
  AUDITOR: 'Auditor',
};

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Builds text and HTML from paragraphs; `button` is the single call to action. */
function compose(subject: string, paragraphs: string[], button?: { label: string; url: string }, after: string[] = []): EmailMessage {
  const text = [...paragraphs, ...(button ? [`${button.label}: ${button.url}`] : []), ...after].join('\n\n');
  const p = (t: string) => `<p>${esc(t).replace(/\n/g, '<br>')}</p>`;
  const html =
    '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f2326">' +
    paragraphs.map(p).join('') +
    (button ? `<p><a href="${esc(button.url)}" style="display:inline-block;padding:12px 20px;background:#0f5c5c;color:#fff;border-radius:8px;text-decoration:none">${esc(button.label)}</a></p>` : '') +
    after.map(p).join('') +
    '</div>';
  return { subject, text, html };
}

export function invitationEmail(d: { organizationName: string; inviterName: string; role: OrgRole; token: string; expiresAt: Date }): EmailMessage {
  const days = Math.max(1, Math.round((d.expiresAt.getTime() - Date.now()) / 86_400_000));
  return compose(
    `You're invited to join ${d.organizationName}`,
    [`${d.inviterName} has invited you to join ${d.organizationName} as ${ROLE_LABEL[d.role]}.`, `The invitation works once and expires in ${days} day${days === 1 ? '' : 's'}.`],
    { label: 'Accept the invitation', url: appUrl(`/invite#${d.token}`) },
    ['If you were not expecting this, you can ignore this email.']
  );
}

export function passwordResetEmail(d: { token: string; minutes: number }): EmailMessage {
  return compose(
    'Reset your password',
    ['Someone asked to reset the password for this email address.', `The link works once and expires in ${d.minutes} minutes.`],
    { label: 'Choose a new password', url: appUrl(`/admin/reset-password#${d.token}`) },
    ['If it was not you, ignore this email: your password stays the same.']
  );
}

export function organizationApprovedEmail(d: { organizationName: string }): EmailMessage {
  return compose(
    `${d.organizationName} is approved`,
    [`${d.organizationName} has been approved. You can sign in and set up your first election.`],
    { label: 'Sign in', url: appUrl('/admin/login') }
  );
}

export function organizationRejectedEmail(d: { organizationName: string; reason: string | null }): EmailMessage {
  return compose(`About your registration of ${d.organizationName}`, [
    `The registration of ${d.organizationName} was not approved.`,
    ...(d.reason ? [`Reason given: ${d.reason}`] : []),
    'If you think this is a mistake, reply to the person who contacted you or register again with more detail.',
  ]);
}
