/**
 * Checks the server's settings before it accepts traffic in production. A missing address used to fall back
 * to http://localhost, which would have put dead links in voters' messages; a bad secret only failed at the
 * first sign-in. Problems stop the deploy instead (the host keeps the previous version running); warnings are
 * features that will not work. Messages name the setting, never its value.
 */
type Env = Record<string, string | undefined>;

export interface ConfigReport {
  errors: string[];
  warnings: string[];
}

/** An https address with nothing after the host ("https://app.example.org"), exactly as browsers send Origin. */
function isPublicOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && !['localhost', '127.0.0.1'].includes(url.hostname);
  } catch {
    return false;
  }
}

export function checkProductionConfig(env: Env): ConfigReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const has = (name: string) => Boolean(env[name]?.trim());
  const on = (name: string) => env[name] === 'true';

  if (!has('DATABASE_URL')) errors.push('DATABASE_URL is missing.');
  const jwt = env.JWT_SECRET ?? '';
  if (jwt.length < 32 || jwt.startsWith('replace-with')) errors.push('JWT_SECRET must be a random value of at least 32 characters.');
  if (!/^[0-9a-f]{64}$/i.test(env.TOKEN_ENCRYPTION_KEY ?? '')) errors.push('TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters.');
  for (const name of ['CLIENT_URL', 'VOTING_LINK_BASE_URL']) {
    if (!isPublicOrigin(env[name] ?? '')) errors.push(`${name} must be the site's https address with nothing after it, e.g. https://app.example.org (no final slash).`);
  }
  if (env.COOKIE_SAME_SITE !== undefined && !['strict', 'lax', 'none'].includes(env.COOKIE_SAME_SITE)) {
    errors.push('COOKIE_SAME_SITE must be strict, lax or none.');
  }

  const email = env.EMAIL_PROVIDER === 'resend';
  if (has('EMAIL_PROVIDER') && !email) errors.push('EMAIL_PROVIDER must be resend or empty.');
  if (email) for (const name of ['RESEND_API_KEY', 'EMAIL_FROM']) if (!has(name)) errors.push(`${name} is missing (EMAIL_PROVIDER=resend needs it).`);
  for (const [flag, from] of [['SMS_ENABLED', 'TWILIO_SMS_FROM'], ['WHATSAPP_ENABLED', 'TWILIO_WHATSAPP_FROM']] as const) {
    if (!on(flag)) continue;
    for (const name of ['TWILIO_ACCOUNT_SID', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET', from]) {
      if (!has(name)) errors.push(`${name} is missing (${flag}=true needs it).`);
    }
  }

  const twilio = on('SMS_ENABLED') || on('WHATSAPP_ENABLED');
  if (!email) warnings.push('Email is off: invitations, password resets and approval notices cannot be sent.');
  if (email && !has('RESEND_WEBHOOK_SECRET')) warnings.push('RESEND_WEBHOOK_SECRET is not set: email delivery and bounces will not be tracked.');
  if (twilio && !(has('TWILIO_AUTH_TOKEN') && has('PUBLIC_SERVER_URL'))) warnings.push('TWILIO_AUTH_TOKEN or PUBLIC_SERVER_URL is not set: SMS/WhatsApp delivery will not be tracked.');
  if (!has('SUPABASE_URL') || !has('SUPABASE_SERVICE_ROLE_KEY')) warnings.push('File storage is not set up: candidate photos and logos cannot be uploaded.');
  if (env.COOKIE_SAME_SITE === 'none') warnings.push('COOKIE_SAME_SITE=none: Safari and private windows block this cookie, so admins are signed out on reload. Use one domain for the site and the API.');
  return { errors, warnings };
}

/** Stops the process when production settings are unusable. Does nothing outside production. */
export function assertProductionConfig(env: Env = process.env): void {
  if (env.NODE_ENV !== 'production') return;
  const { errors, warnings } = checkProductionConfig(env);
  for (const w of warnings) console.warn(`[Config] ${w}`);
  if (errors.length === 0) return;
  for (const e of errors) console.error(`[Config] ${e}`);
  console.error('[Config] The server did not start. Correct the settings above and deploy again.');
  process.exit(1);
}
