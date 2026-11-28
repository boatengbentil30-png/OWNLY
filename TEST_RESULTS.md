# Pilot verification

`npm test` passed on Windows with Node 24.20.0. The integration test exercised upload authorization, image validation, duplicate detection, passport fingerprinting, reduced-resolution preview generation, server-owned pricing, payment signature rejection, concurrent payment confirmation and replay, exactly-once creator earnings, buyer-only original access, licence certificate delivery, report submission and denial of unauthorized moderation access.

The provider was an isolated test double. No network sandbox transaction, browser layout test, hosted deployment, moderation resolution test, load test or security audit was performed.

