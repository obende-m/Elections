# Deployment guide

Where everything runs:

| Part | Service | Address (example) |
|---|---|---|
| Website | Vercel | `https://app.example.org` |
| Server | Render | `https://api.example.org` |
| Database and images | Supabase | (not public) |
| Email | Resend | sends from `elections@example.org` |
| SMS / WhatsApp (optional) | Twilio | |

Use **new** projects for all of them. Never reuse or connect to the original IDA system's.

**Use your own domain for real elections.** Sign-in keeps admins signed in with a cookie. If the website and
server are on unrelated addresses (`*.vercel.app` and `*.onrender.com`), Safari and private windows block it, and
admins are signed out whenever they reload. Voters are not affected, since they do not sign in.

## Free trial without a domain

Good for trying everything with a few people; not for a real election. Follow the steps below with these differences:

| Step | Difference |
|---|---|
| Supabase | The free plan is enough. It has no downloadable daily backups and pauses a project left unused for about a week. |
| Render | `render.yaml` is set to the free plan. Skip the custom domain and use the `https://….onrender.com` address. |
| Vercel | Skip the custom domain and use the `https://….vercel.app` address. |
| `COOKIE_SAME_SITE` | `none` (not `strict`) |
| `CLIENT_URL`, `VOTING_LINK_BASE_URL`, `VITE_PUBLIC_SITE_URL` | The Vercel address, no final slash |
| `PUBLIC_SERVER_URL` | The Render address. `VITE_API_URL` is the same address followed by `/api`. |
| Email | Without a domain, Resend only delivers to the address you signed up with. Set `EMAIL_FROM` to `Elections <onboarding@resend.dev>`. |
| Messages to other testers | Twilio's WhatsApp Sandbox: each tester first sends the sandbox's join code from their phone. Set `WHATSAPP_ENABLED=true`, the Twilio settings, and leave `TWILIO_INVITE_CONTENT_SID` empty. |

- **Order**: the server needs the website's address and the website needs the server's. Deploy Vercel first to learn its
  address, then Render, then set `VITE_API_URL` on Vercel and redeploy it.
- **Admins should use Chrome or Edge** in a normal window. Safari and private windows sign them out on reload. Voters can
  use any browser.
- **Keep it awake**: have a free uptime monitor open `https://….onrender.com/api/health/ready` every 5 minutes. Otherwise
  the server sleeps, the first visit is slow, and queued voting links wait.

When you buy a domain, change the addresses, set `COOKIE_SAME_SITE=strict`, verify the domain in Resend, change the Render
plan to `starter`, and redeploy both. Do it between elections: links already sent use the old address.

## 1. Supabase (database and images)

1. Create a project. Pick the **Frankfurt (eu-central-1)** region, the same as the server in `server/render.yaml`.
   If you prefer another region, change both: distance between them slows every page.
2. Choose a plan with daily backups before a real election, and check that the plan does not pause idle projects.
3. From **Connect**, copy two connection strings and put the database password in each:

   | Setting | Use | Add at the end |
   |---|---|---|
   | `DATABASE_URL` | Transaction pooler (port 6543) | `?pgbouncer=true&connection_limit=10&pool_timeout=30` |
   | `DIRECT_URL` | Session pooler (port 5432) | nothing |

   Do not use the "direct connection" string: by default it needs IPv6, which Render does not offer.
   If the password contains characters such as `@ : / ? #`, URL-encode them.
4. In **Storage**, create a **public** bucket named `candidate-photos`.
5. From the project's API settings, copy the project URL and the **service role** (secret) key. The key gives full
   access: it goes into Render only.

Tables are created by the server on its first start. Do not create any by hand.

## 2. Resend (email)

1. Add your domain in Resend and create the DNS records it shows. Wait until it says verified.
2. Create an API key with "Sending access".

Email is what sends invitations, password resets and approval notices, so set it up even if voters will get SMS.
The free plan has a daily limit. Set `RESEND_DAILY_LIMIT` to your plan's limit (leave it empty if there is none) and
sending waits for the next day instead of failing.

## 3. Render (server)

1. New → **Blueprint**, choose this repository, the branch to deploy, and the blueprint file `server/render.yaml`.
2. It creates a **free** service, for the trial. Before a real election change `plan` to `starter` in that file: a free
   service sleeps when idle, so voters would wait and voting links would stop sending.
3. Fill in the settings it asks for:

   | Setting | Value |
   |---|---|
   | `DATABASE_URL`, `DIRECT_URL` | From step 1 |
   | `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY` | Generate both with the commands in `server/.env.example` |
   | `CLIENT_URL`, `VOTING_LINK_BASE_URL` | `https://app.example.org`: https, no final slash |
   | `COOKIE_SAME_SITE` | `strict` |
   | `PUBLIC_SERVER_URL` | `https://api.example.org` |
   | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME`, `SEED_ADMIN_PASSWORD` | Your own first administrator account, with a strong password |
   | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | From step 1 |
   | `SUPABASE_PHOTOS_BUCKET` | `candidate-photos` |
   | `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM` | `resend`, the key, e.g. `Elections <elections@example.org>` |
   | `PUBLIC_REGISTRATION_ENABLED` | `false` until you want other organisations to register |
   | `SMS_ENABLED`, `WHATSAPP_ENABLED` | `false` until Twilio is ready; leave the `TWILIO_...` settings empty |

4. Keep a copy of `TOKEN_ENCRYPTION_KEY` in a password manager. **Never change it while a secret ballot is open**: votes
   waiting to be counted could no longer be read.
5. Add the custom domain `api.example.org` to the service and create the DNS record Render shows.

The server checks these settings when it starts. If one is missing or malformed it does not start, and the log lists
what to correct on lines beginning `[Config]`. Values are never printed.

Deploys are manual (`autoDeploy: false`), so pushing code never restarts the server during an election. Deploy from the
Render dashboard.

## 4. Vercel (website)

1. Import this repository and set **Root Directory** to `client`.
2. Set these, then deploy:

   | Setting | Value |
   |---|---|
   | `VITE_API_URL` | `https://api.example.org/api` |
   | `VITE_PUBLIC_SITE_URL` | `https://app.example.org` |

3. Add the domain `app.example.org`. These settings are built into the site, so redeploy after changing one.

## 5. Delivery tracking

- **Resend → Webhooks**: add `https://api.example.org/api/webhooks/resend` with the `email.*` events, put its signing
  secret in `RESEND_WEBHOOK_SECRET` on Render, and redeploy.
- **Twilio** needs no webhook setup: the server gives it the address when sending. It does need `TWILIO_AUTH_TOKEN`.

## 6. Check the deployment

- [ ] `https://api.example.org/api/health/ready` shows `READY`. `TENANT_ROLE_UNAVAILABLE` means the database user cannot
      switch role: see `docs/TENANT_SECURITY.md` (L6).
- [ ] You can sign in at `/admin/login`, and are **still signed in after reloading**, including in Safari or on an iPhone.
- [ ] You changed the administrator password.
- [ ] "Forgot password" sends an email that arrives.
- [ ] You can create an organisation and upload a logo.
- [ ] In Supabase, the newest rows of `audit_logs` show **your own** public address in `ipAddress`. If everyone shows the
      same address, the sign-in limit (10 attempts in 15 minutes per address) would be shared by all users, and
      `trust proxy` in `server/src/app.ts` needs adjusting before launch.
- [ ] Sharing the site's address in WhatsApp shows the preview image.

## 7. Trial election

Use a separate election with 5–10 real people and their own phones:

1. Import them, send links by the channels you will really use, and vote from iPhone and Android.
2. Check that a used link is refused, that a reminder replaces the old link, and that the totals are right after closing.
3. Download the PDF and Excel reports.

## Before every election

1. Set uptime alerts on `https://api.example.org/api/health/ready`.
2. Take a backup just before opening and just after closing, using the `DIRECT_URL` value:
   `pg_dump "$DIRECT_URL" -n public -Fc -f elections-$(date +%F-%H%M).dump`
3. Once, practise restoring into a separate scratch database, never the live one:
   ```bash
   createdb restore_check
   psql -d restore_check -c "CREATE ROLE platform_app NOLOGIN"
   pg_restore -d restore_check --clean --if-exists --no-owner elections-<date>.dump
   ```
   Then start a local server against it with the same `TOKEN_ENCRYPTION_KEY`, and compare a few totals.
4. Check that your Resend and Twilio limits cover every voter plus reminders.
5. Make sure at least two people can manage the organisation.
6. For thousands of voters, send links in stages. In a local load test the server handled about 30–50 complete votes a
   second without losing or repeating any. A small Render service will be slower, so repeat the test on it, or use a
   larger one on the day.

## During an election

- **Do not deploy** or change settings.
- Use **Pause** for an interruption. Use **Lock** only if you suspect tampering.
- Positions and candidates cannot change after the first vote.

## If something goes wrong

- **Website**: Vercel → Deployments → promote the previous one.
- **Server**: Render → Deploys → roll back. Roll back only to a version that knows the current database changes; if unsure,
  fix forward.
- Never run `prisma migrate reset` or `prisma db push` on the live database.

## Moving IDA's old elections here (optional)

Not needed for new elections. Do it on a **copy** first, as described in `docs/PROGRESS.md` (Phase 13), and run
`server/scripts/find-duplicate-contacts.ts` before migrating.
