# End-to-end smoke test

`smoke.mjs` checks a **running** platform the way people use it:

1. **API checks** that follow the calls the screens make:
   - sign-in (with the email typed in a different letter case);
   - every workspace data endpoint, analytics fields, send preview and reports;
   - certified records and the platform console endpoints;
   - that no response contains a voting link;
   - optionally, a voter casting a ballot once.
2. **A browser walk-through** at desktop (1366 px) and phone (390 px) width:
   - every workspace page and every console page, checked for horizontal overflow;
   - the old `/admin/...` redirects, and the "Organization not found" page;
   - reloading during a session refresh;
   - the schedule time-zone note, and the platform announcement round trip;
   - optionally, a voter going from the link to "vote is recorded" on a phone;
   - console errors and server errors are collected throughout.

It creates an election, changes the platform announcement (and clears it), and casts ballots. It therefore refuses non-local URLs unless `E2E_ALLOW_REMOTE=1`; use that only for a disposable environment.

## Run it locally

```bash
# 1. A local database with demo data (synthetic only; seed-demo refuses non-local databases)
cd server
export DATABASE_URL=postgresql://user:pass@localhost:5432/elections_demo DIRECT_URL=$DATABASE_URL
export SEED_ADMIN_EMAIL=admin@demo.local SEED_ADMIN_NAME="Demo Admin" SEED_ADMIN_PASSWORD=<a long password>
npx prisma migrate deploy && npm run prisma:seed && npx ts-node --transpile-only prisma/seed-demo.ts
#    seed-demo prints voting links for the demo voters: keep two of them.

# 2. Start the API (another terminal) and the client (another terminal)
PORT=3001 JWT_SECRET=<anything> TOKEN_ENCRYPTION_KEY=<64 hex chars> CLIENT_URL=http://localhost:5173 npm run dev
cd ../client && npm run dev

# 3. Run the smoke test
cd ../e2e && npm install
E2E_EMAIL=admin@demo.local E2E_PASSWORD=<the password> E2E_VOTE_LINKS="<link 1>,<link 2>" npm run smoke
```

| Variable | Default | Meaning |
|---|---|---|
| `E2E_WEB_URL` | `http://localhost:5173` | The client |
| `E2E_API_URL` | `http://localhost:3001/api` | The API |
| `E2E_EMAIL`, `E2E_PASSWORD` | (required) | An organisation owner who is also platform staff (the seed admin owns the demo organisation) |
| `E2E_VOTE_LINKS` | none | `<API link>,<browser link>`: unused voting links, the first cast through the API, the second through the browser (either may be empty, e.g. `,<link>`). Each link can vote once. |
| `E2E_BROWSER` | `chrome` | `chrome` or `msedge` (installed browser), or `chromium` (after `npx playwright-core install chromium`) |
| `E2E_SKIP_BROWSER` | | `1` for API checks only |
| `E2E_SCREENSHOTS` | `e2e-screenshots` | Where screenshots go (ignored by git) |

The sign-in limit (10 attempts per 15 minutes per address) counts these runs too. If sign-in starts failing with "Too many login attempts", restart the API or wait.
