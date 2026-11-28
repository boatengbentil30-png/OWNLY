# OWNLY photo pilot

A responsive creator marketplace with personal and business account registration, protected image publishing, public storefronts, SHA-256 content passports, share links, personal and commercial licence offers, server-verified Paystack sandbox checkout, buyer downloads, reporting and moderation.

## Reuse checks

Signed-in users can compare an image against public OWNLY listings by SHA-256. The browser submits only the fingerprint. A match indicates identical file bytes. Business accounts use the same storefront and licensing workflow as personal accounts.

## Run

Requires Node.js 24 or newer. Run `npm ci` and `npm start`, then open http://localhost:3000. `npm test` runs the photo sale integration test using a provider stub. The test uses an isolated temporary database and never contacts Paystack.

The pilot uses a single Node service, Sharp and SQLite. The initial database schema is created on boot. SQLite stores originals and previews in the private database file. Back up the persistent store using SQLite-aware tools. Before scaling beyond a single pilot instance, migrate the records to PostgreSQL and private originals to object storage.

## Sandbox deployment

Set `PUBLIC_ORIGIN` to the assigned HTTPS origin. Mount a persistent volume and set `DATA_DIR` to its mount directory. Deploy one replica. Configure `PAYSTACK_SECRET_KEY` in the host's secret settings with a test key. Set the Paystack test webhook to the HTTPS origin plus `/api/webhooks/paystack`. The adapter uses Paystack's legacy `X-Paystack-Signature` header and independently verifies transaction results. Checkout is disabled when the key is absent. The server refuses live keys.

For moderation, register the intended moderator, confirm the account identifier through the database, and set it as `ADMIN_USER_ID`. Do not set this value to an unverified user's identifier.

For a deployed smoke test, register a creator and a buyer, publish a rights-cleared photo, open the share link as the buyer, complete a Paystack test transaction, confirm the certificate and original download, and inspect the sandbox creator earnings. Use a third account to check that the original remains private. The test payment balance is a ledger record only and has no payout functionality.

## Scope

The creator claim is a registration record. The branded, reduced preview strips source metadata and does not prevent copying. The product is a partial Phase One delivery. Short video, draft/private publishing controls, malware scanning, email verification and password recovery, advanced analytics, refunds, settlement and payouts, the requested TypeScript monorepo, and the full Phase One deployment and security reviews remain pending. Registration is restricted operationally to a controlled pilot until those account and moderation controls are added. There is no live payment handling.

No hosted deployment or live Paystack sandbox payment has been verified. Source is provided as an archive pending connection to an authorized deployment repository and hosting environment.

