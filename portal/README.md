# De La Mora client portal

A private, bilingual portal at `portal.delamorabusiness.com`: clients sign in to upload and sign documents, request appointments and see invoices; Karla manages clients, document requests, signatures, appointments and invoices. It runs on Cloudflare's free plan, separately from the website in the repository root.

| Part | Where |
| --- | --- |
| Pages and screens | `public/` (plain JavaScript, no build step) |
| API | `functions/api/[[path]].js`, which calls `src/` |
| Emails, reminders, monthly requests and drafts | `notifier/`, a Worker with no public address that runs every 5 minutes |
| Database | D1, `migrations/` |
| Documents | R2, private; only the API can read it |

## Rules the code keeps

- **Who sees what.** Every client query filters by the signed-in person's id. Everything under `/admin` needs Karla's role. Another client's file answers "not found".
- **Sign-in.** By invitation only, with Turnstile, a password and an authenticator code. A device can be saved for 30 days and then needs only the password. Changing the password, or a fresh sign-in link, clears saved devices.
- **Passwords** are stretched in the browser (PBKDF2-SHA256, 600,000 rounds) because the free plan allows about 10 ms of processing per request. The server stores a keyed hash of the result. Invoice PDFs are drawn in the browser for the same reason.
- **Files.** 25 MB each, a fixed list of types, contents checked against the name, always downloaded and never opened in place. Uploads stop at 9 GB in total, inside R2's free 10 GB.
- **Keeping records.** Each document is kept until the end of the year plus 7 years (a setting). After that it is flagged for Karla. Nothing is deleted automatically.
- **Signatures.** For each document Karla chooses the portal or Zoho Sign. In the portal, the server saves who signed, when, from where, the exact words they agreed to and the file's SHA-256 sum from R2; none of it can change afterwards. The browser draws the signed PDF from the original and that record on every download. Zoho's API costs money per document, so that route is a guided hand-off: Karla sends from Zoho Sign's free plan (5 a month) and files the signed PDF here.
- **Emails** contain no amounts, file names or documents. At most 45 an hour go out, because Zoho's lowest published limit is 50.
- **Sent invoices never change.** Names, address and payment details are copied into the invoice when it is sent.

## Secrets

Never in this repository, which is public. They are set in Cloudflare:

| Name | On | What |
| --- | --- | --- |
| `APP_SECRET` | Pages and notifier, the same value | 32 or more random characters. Changing it breaks every password and authenticator. |
| `TURNSTILE_SECRET` | Pages | From the Turnstile widget |
| `SMTP_PASS` | notifier | An app password made in Zoho's security settings for the address in `notifier/wrangler.jsonc`. Until it is set, emails wait up to 3 days. |

## Working on it

```sh
npm install
npm test                 # the API and notifier, against an in-memory database
npm run db:local         # create the local database
npm run dev              # http://localhost:8788, needs a .dev.vars file with the values above
npm run vendor           # only after changing the PDF, PDF viewer or QR library versions
```

Branches other than `main` publish to a test address with their own database, their own storage and no emails. Use made-up data there.

A merge to `main` publishes the pages and API only. Apply new files in `migrations/` to the live database, and deploy `notifier/`, before merging a change that needs them.

## Going live

1. Apply `migrations/` to `delamora-portal`, and set the secrets.
2. Deploy `notifier/` (`npx wrangler deploy -c notifier/wrangler.jsonc`).
3. Turn on production deployments for the `delamora-portal` Pages project, merge to `main`, and add `portal.delamorabusiness.com` as its custom domain.
4. Create Karla's account: add one `users` row with role `admin` and one invitation link (see `makeLink` in `src/auth.js`).

If Karla loses both her phone and her recovery codes, repeat step 4 for her existing row after clearing `totp_secret`, `totp_enabled` and `totp_last_step`.
