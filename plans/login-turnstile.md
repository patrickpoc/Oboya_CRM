# Cloudflare Turnstile on email+password sign-in

- status: implemented — awaiting e2e + staging checks (criteria 59–65)
- requested: 2026-12-16 · by: user (via orchestrator)

## Goal
Make brute-forcing email+password sign-in harder with Cloudflare Turnstile, switched on and off through env. Enforcement uses **Supabase Auth's native CAPTCHA** (Dashboard → Authentication → Attack Protection → Turnstile, which holds the secret key). A check done only in the app could be bypassed by calling Supabase Auth with the public anon key. The app renders the widget and passes `options: { captchaToken }`. When Supabase CAPTCHA is on, GoTrue also requires a token on `/recover` (forgot password). Login and forgot-password get the widget. `/change-password` has no widget: its current-password check moved into the database function `crm_verify_current_password` (rate limited, no GoTrue grant), so CAPTCHA never affects it.

**Out of scope:** Casdoor SSO. Casdoor's own login and signup already have Turnstile. No widget goes on the Casdoor button or flow, and the Casdoor flow must stay captcha-free (verified below).

### Design decisions
- **Env (server-read, no `NEXT_PUBLIC_`)**: `TURNSTILE_ENABLED` (`true`/`1`, trimmed, case-insensitive) + `TURNSTILE_SITE_KEY`. Turnstile is enabled only when the flag is true **and** the site key is non-empty. The pages read the env at request time (`await connection()` from `next/server`, per `node_modules/next/dist/docs/01-app/02-guides/environment-variables.md` "runtime environment variables"), so toggling it needs a redeploy/restart but no rebuild. The values reach the client forms as props, in the same way as `casdoorEnabled`. The site key is public by design. The Turnstile **secret** lives only in the Supabase dashboard. It never appears in the repo, `.env.example` or app env.
- **Helper**: `src/lib/auth/turnstile.ts` (`import "server-only"`), `getTurnstileConfig(env = process.env): { enabled: boolean; siteKey: string | null }`, pure and testable. It follows the existing `src/lib/auth/casdoor/config.ts` pattern.
- **Widget: no new dependency.** A hand-written client component, `src/app/(auth)/_components/Turnstile.tsx`:
  - Loads `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` once through a module-level promise that injects a `<script>` tag. This avoids `next/script` ordering issues and stays idempotent across mounts.
  - Calls `turnstile.render(el, { sitekey, language, callback, "expired-callback", "error-callback", size: "flexible" })`, with `language` taken from `useLocale()` (`en`, `pt-br`, `es`, `zh-cn`).
  - Removes the widget on unmount.
  - Exposes `reset()` via a ref/imperative handle. Tokens are single-use, so the forms reset the widget after **every** submit attempt, success or failure.
  - Has a minimal local type declaration for `window.turnstile`. It renders nothing when it is not given a site key.
  - Keeps the 375px layout working through `size: "flexible"` and a full-width container.
- **CSP**: `next.config.ts` sets only `frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`, with no `script-src`/`frame-src`/`connect-src`. `src/proxy.ts` sets no CSP. No header change is needed.
- **Callers of captcha-gated GoTrue endpoints** (`/token?grant_type=password`, `/recover`, `/otp`, `/signup`, `/magiclink`, `/resend`). GoTrue exempts `/verify`, the PKCE grant, refresh and all `/admin/*` (service role).
  | Caller | Endpoint | Handling |
  |---|---|---|
  | `src/app/(auth)/login/LoginForm.tsx:83` `signInWithPassword` | password grant | pass `captchaToken` (task 3) |
  | `src/app/(auth)/forgot-password/ForgotPasswordForm.tsx:30` `resetPasswordForEmail` | `/recover` | pass `captchaToken` (task 4) |
  | `src/app/api/crm/me/change-password/route.ts` probe | password grant | replaced by DB function `crm_verify_current_password` (task 5); no captcha involved. |
  | Casdoor: `src/lib/crm/server/admin-only/casdoor-session.ts` (`admin.auth.admin.listUsers/getUserById/createUser/updateUserById/generateLink`) | `/admin/*` (service role) | exempt. No change. |
  | Casdoor: `src/app/callback/route.ts:263` `supabase.auth.verifyOtp({ email, token, type: "email" })` on the SSR anon client, with the OTP from `admin.generateLink` | `/verify` | not captcha-gated in GoTrue. **No change expected**; verify on staging (AC). Fallback, only if staging proves otherwise: in `admin-only/casdoor-session.ts`, return `link.properties.hashed_token` and call `verifyOtp({ token_hash, type: "magiclink" })` (still `/verify`). If that is gated too, stop and re-plan. Never add a widget to the Casdoor flow. |
  | `src/app/(auth)/auth/callback/route.ts:19` `exchangeCodeForSession` | PKCE grant | exempt. No change. |
  | `tests/rls/global-setup.ts:119` `signInWithPassword` | password grant | the RLS test project keeps Supabase CAPTCHA **off** (documented). No code change. |
  | e2e `login()` helpers (`e2e/*.spec.ts`) fill `/login` | password grant | run with Turnstile disabled and CAPTCHA off on the e2e project, or with Cloudflare's always-pass test site key `1x00000000000000000000AA` plus its test secret set **in Supabase only**. No code change. |
  | `scripts/create-admin-user.mjs`, `scripts/seed-*`, `src/lib/crm/server/admin-only/{users-admin,auth-metadata}.ts` | `/admin/*` | not affected. |

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 1 | Env helper `getTurnstileConfig` + unit tests (flag true/1/TRUE/false/unset, key empty/whitespace, enabled only when both are set) | builder-crm-data | `src/lib/auth/turnstile.ts`, `src/lib/auth/__tests__/turnstile.test.ts` | no |
| 2 | Turnstile client component (explicit loader, render/remove, `reset()` handle, callbacks `onToken(token \| null)`, `onError`, locale) | builder-crm-data | `src/app/(auth)/_components/Turnstile.tsx` | no |
| 3 | Login: `page.tsx` awaits `connection()` and passes `turnstileSiteKey` (string or null). `LoginForm` renders the widget inside the email/password `<form>`, under the password field. Only the password submit is gated: it stays disabled until a token exists. It sends `options: { captchaToken }` and resets the widget and token after every attempt. Widget error or expiry shows `auth.captchaFailed` / `auth.captchaExpired`. The Casdoor button and its block are **unchanged** and never wait for a token. | builder-crm-data | `src/app/(auth)/login/page.tsx`, `src/app/(auth)/login/LoginForm.tsx` | no |
| 4 | Forgot password: same pattern. `page.tsx` passes the key, and `resetPasswordForEmail(email, { redirectTo, captchaToken })` resets the widget after submit | builder-crm-data | `src/app/(auth)/forgot-password/page.tsx`, `src/app/(auth)/forgot-password/ForgotPasswordForm.tsx` | no |
| 5 | (Revised in fix loop 1) Change password has no widget. Migration `20261216000000_crm_verify_current_password.sql` adds `crm_verify_current_password(text)` (security definer, bcrypt check on the caller row, rate limit inside, raises `rate_limited`). The route calls it through the user-scoped client; no GoTrue password grant. | builder-crm-data | `supabase/migrations/20261216000000_crm_verify_current_password.sql`, `src/app/api/crm/me/change-password/route.ts` | no |
| 6 | Copy for tasks 3–5 | builder-crm-data | `messages/en/auth.json` | no |
| 7 | Docs/env: add `TURNSTILE_ENABLED=false` and `TURNSTILE_SITE_KEY=` to `.env.example`, commented, names only with no secret value. Note there that the Supabase Attack Protection toggle and secret **must match**: flag off with Supabase on means every password sign-in and reset fails (Casdoor still works); flag on with Supabase off means the widget shows but nothing is enforced. Expand `docs/SECURITY.md` §1 CAPTCHA (Turnstile, secret only in Supabase, matching env, rollout order: deploy env first → enable in Supabase; rollback in reverse; Casdoor is out of scope and unaffected; RLS/e2e projects keep CAPTCHA off or use test keys). Add the env table rows in `docs/SUPABASE.md`. | builder-crm-data | `.env.example`, `docs/SECURITY.md`, `docs/SUPABASE.md` | yes (doc/env only, no shared files with 1–6) |
| 8 | Mirror new `auth.*` keys | i18n | `messages/{pt-BR,es,zh-CN}/auth.json` | no (after 1–7) |

Tasks 1–6 are sequential because they share a single owner and the 2 → 3/4/5 dependency. Task 7 may run alongside them. No changes are planned in `src/app/callback/**` or `admin-only/casdoor-session.ts` unless the staging check fails (see the fallback above).

## i18n
New keys in `messages/en/auth.json`:
- `auth.captchaFailed`: "The security check failed. Please try again."
- `auth.captchaExpired`: "The security check expired. Please complete it again."
- `auth.captchaLabel`: "Security check" (accessible label for the widget container)

No changed keys.

## Acceptance criteria
- [x] `getTurnstileConfig` returns `enabled: true` only for `TURNSTILE_ENABLED` in {`true`,`1`} (case-insensitive, trimmed) **and** a non-blank `TURNSTILE_SITE_KEY`. Otherwise it returns `{ enabled: false, siteKey: null }`. Covered by `src/lib/auth/__tests__/turnstile.test.ts`.
- [ ] With Turnstile disabled, `/login` and `/forgot-password` render exactly as before: no widget, no request to `challenges.cloudflare.com`, submit enabled. `npm run test:e2e` passes unchanged.
- [ ] With Turnstile enabled (test site key `1x00000000000000000000AA`, test secret in Supabase), the widget appears on the email/password form and forgot-password. The submit stays disabled until a token arrives. Sign-in and reset email succeed.
- [ ] With Turnstile enabled, the "Sign in with Casdoor" button works immediately without a token, no widget is added to the Casdoor block, and a full Casdoor sign-in (`/callback` → `verifyOtp`) succeeds while Supabase CAPTCHA is on (manual check on staging).
- [ ] With Turnstile enabled, a wrong password shows `invalidCredentials` and the widget resets, so a second attempt gets a fresh token. The blocked test key `2x00000000000000000000AB` shows `captchaFailed`. An expired widget shows `captchaExpired` and disables submit again.
- [ ] A direct `POST {SUPABASE_URL}/auth/v1/token?grant_type=password` with the anon key and no `captcha_token` is rejected once Supabase CAPTCHA is on (manual check on staging).
- [ ] `/api/crm/me/change-password` verifies the current password with `crm_verify_current_password`: wrong password returns `wrong_current_password` (400), the 6th attempt in 15 minutes returns 429 (`P0429`), and it works with Supabase CAPTCHA on (unit test + `tests/rls/verify-password.test.ts`).
- [ ] Recovery-link `/auth/callback` (PKCE) still works with CAPTCHA on.
- [x] No new npm dependency, and no `NEXT_PUBLIC_TURNSTILE_*` variable is introduced. No Turnstile secret value appears anywhere in the repo, including `.env.example`.
- [ ] Widget and forms are usable at 375px with no horizontal scroll. Only brand tokens are used.
- [x] `.env.example`, `docs/SECURITY.md` and `docs/SUPABASE.md` document both vars, the must-match rule, the rollout order and the Casdoor exclusion.
- [ ] lint + i18n:check + test + build pass, plus e2e (UI changed).

## Risks / notes
- **Auth / API route / secrets:** this touches `src/app/(auth)/**`, `src/app/api/crm/me/change-password`, `supabase/migrations/`, `.env.example` and `docs/SECURITY.md`, so **`security-reviewer` is required**.
- **Config mismatch is a lockout risk:** if Supabase CAPTCHA is on while `TURNSTILE_ENABLED` is off or the site key is wrong, every password sign-in, reset and change fails. Casdoor sign-in still works and is the recovery path. Rollout: set the env and redeploy first, confirm the widget works, then enable it in Supabase. Disable in reverse order.
- **Casdoor exemption is an assumption about GoTrue** (`/verify` and `/admin/*` not captcha-gated). It must be confirmed on staging before enabling CAPTCHA in production. A fallback is listed above, and the flow must never require a widget.
- Env is read at request time (`connection()`), so it needs a redeploy/restart but not a rebuild. Because the vars are not `NEXT_PUBLIC_`, they never reach client bundles directly, only through props.
- Single-use tokens: every path that calls GoTrue must reset the widget afterwards. A missed reset causes failures on the second attempt.
- The `tests/rls` and e2e Supabase projects must keep CAPTCHA off, or use Cloudflare test keys.
- Turnstile loads a third-party script and iframe from `challenges.cloudflare.com` on auth pages only. Any future strict CSP must allow that origin.
