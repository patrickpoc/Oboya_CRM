# Contact capture and events

Sellers scan cards, logos or directory pages (OCR runs in the browser), confirm the company in Oboya Atlas, match the CRM, then save an account, contact, note and optional event membership.

## Flow
1. `GET /api/crm/capture/atlas/search` and `/options`, `POST /api/crm/capture/atlas/companies` (proxy to Atlas; `events.create`, create needs `accounts.create`).
2. `POST /api/crm/capture/match` calls RPC `crm_capture_match`.
3. `POST /api/crm/capture/commit` calls RPC `crm_capture_commit` (one transaction, idempotent by `captureKey`). The Atlas ref is kept in `crm_captures.atlas_ref`.

## Env
`ATLAS_API_URL_BR`, `ATLAS_API_URL_ZA`, `ATLAS_API_URL_US` plus the existing `ATLAS_INTEGRATION_SECRET[_<CC>]`. Server-only. Atlas needs `[crm] inbound = true`.

## Privacy
- Images and raw OCR text never leave the browser; only the confirmed fields are saved.
- Accepted disclosure: the match RPC returns, for accounts and contacts the caller cannot see, the name, city, country, owner name (the profile name only, never the email; generic when empty) and the match reason and score. It never returns the id, contact details or any other field, so duplicates across sales scopes are caught without opening the record.
- Self-take of an existing account (`nominate: self`) is allowed only when the caller can see it (`crm_can_see_record`) and its owner is not an active user (status other than `active`; active read_only users still own). Anything else, including every pooled account, answers `owner_taken`; pooled accounts are claimed through the account pool. The take is a locked, conditional update, so a concurrent reassignment also answers `owner_taken`.
- `atlasRef` must match `atlas:<CC>:<id>` (id up to 120 chars) in every commit mode, and `atlasUrl` returned by Atlas must be an https URL.

## Error codes
RPC: `forbidden` (403), `exists` (409), `validation` (422), `bad_nominee` and `owner_taken` (422), `rate_limited` (429). Atlas proxy: `not_configured` and `crm_off` (503), `unauthorized`, `wrong_country`, `invalid_response`, `unavailable` (502), `exists` (409 with companies), `name_required|bad_cnpj|bad_cnae|bad_municipality|bad_phone|bad_segment` (422).

## Runbook
- 503 `not_configured`: set the URL and secret for the country.
- 502 `unauthorized`: secret mismatch or clock skew over 300 s.
- 503 `crm_off`: set `[crm] inbound = true` in the Atlas config.
- 502 `wrong_country`: the Atlas URL serves another country.

## OCR assets (self-hosted)
tesseract.js loads its worker, wasm core and language data from `/tesseract/` on our own origin, never from a CDN. `scripts/copy-tesseract-assets.mjs` (run by `postinstall` and `prebuild`) copies them from `node_modules` (`tesseract.js`, `tesseract.js-core`, `@tesseract.js-data/{eng,por,spa,chi_sim}`) into `public/tesseract/`, which is gitignored. Bumping tesseract.js needs no other step; re-run `npm install` or `npm run build`.
