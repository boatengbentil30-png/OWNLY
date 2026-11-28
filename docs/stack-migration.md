# OWNLY stack migration

The current Railway service runs the JavaScript pilot and stores SQLite at /data/ownly.sqlite. This branch starts the PostgreSQL data model without changing the service. The schema is a draft for Prisma 6 and needs validation and generated migrations before use.

## Migration checkpoints

1. Verify a recoverable volume backup. Rehearse on a private SQLite backup and a separate PostgreSQL instance. Keep original assets and production records out of source control and logs.
2. Import users, sessions, assets, orders, ledger, reports and moderation in foreign-key order inside a transaction. Preserve identifiers, scrypt credential hashes, session expiry, provider payment references, licence terms and original/preview bytes. Convert ISO timestamps to date values, and SQLite integer flags to booleans. Old accounts without the kind column default to personal.
3. Reconcile per-table counts, primary keys, binary SHA-256 fingerprints and balanced ledger entries. Repeating the import must produce the same result. Do not apply a migration to production until a full fixture rehearsal passes.
4. Build strict TypeScript workspaces for the Next.js App Router web app, NestJS REST/OpenAPI and authenticated Socket.IO, BullMQ processing workers, and shared validation contracts. Port one complete sale flow before switching traffic. Preserve current share URLs and checkout verification semantics. Add a PWA manifest without caching private originals, sessions or checkout responses.
5. Rehearse a write freeze, final import, verification and rollback with staging resources. Redirect traffic only after verifying account access, publishing, licensing and authorization through HTTPS. If a rollback occurs after PostgreSQL accepts writes, reconcile those writes before reopening SQLite.

No production data was inspected or copied. This branch has not been deployed.
