# TrueMed Capture Admin

The admin panel for TrueMed Capture: users, facilities, labs and compendiums,
ICD-10, usage and the audit log. Split out of the capture app (truemed-capture)
so it is deployed and signed into separately.

## How it relates to capture

- **Same database.** Both apps use the same Supabase project — dev for local,
  live for production.
- **No migrations here.** The schema belongs to the truemed-capture repo. Push
  migrations from there (`npm run db:push` / `npm run db:push:prod`) before
  deploying this app. On start, `src/instrumentation.ts` checks the columns it
  needs, and `/api/health` answers 503 while any is missing.
- **Separate login.** Its own session cookie (`sb-truemed-admin-auth-token`), so
  signing into one app never signs you into the other, even on localhost.
- **Who can sign in:** `canUseAdmin()` in `src/lib/roles.ts` — today
  `super_admin` only. Anyone else gets the same "Incorrect email or password"
  as a wrong password, and the attempt is logged as `role_too_low`.
- **Invites are accepted in capture.** Invite and resend emails link to
  `CAPTURE_URL`; admin's own password resets link to `APP_URL`.
- **No background jobs.** The stale-row sweep and retention purge run in capture.

## Local development

```
cp .env.example .env.local   # same Supabase values as capture's dev; APP_URL=http://localhost:3001, CAPTURE_URL=http://localhost:3000
npm install
npm run dev                  # http://localhost:3001
```

Add `http://localhost:3001/auth/confirm` (and the production admin origin's
`/auth/confirm`) to Supabase → Authentication → URL Configuration → Redirect URLs.

## Checks

```
npm run test:unit && npm run typecheck && npm run lint
```

## Deploy

Its own ECS service, ECR repository and secret (`truemed-capture-admin/env`,
filled by `sh scripts/create-env-secret.sh`). The Dockerfile builds a
standalone Next.js server on port 3000.
