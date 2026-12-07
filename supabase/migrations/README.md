# Database migrations

Apply these files in order to an empty Supabase database (local CLI or hosted SQL editor):

1. `20261125000100_independent_health.sql` — accounts, profiles, two-person pairing, health records, and per-record share grants.
2. `20261125000200_private_attachments.sql` — private files bound to a record, plus a closed storage bucket.
3. `20261125000300_integrated_sleep.sql` — structured sleep rows that follow the same record visibility rules.

No migration inserts people, messages, dates, or files. A profile row is created only when a confirmed user signs up. Sharing is off until someone grants a single record to their paired partner.

Row Level Security is enabled and forced. `anon` cannot read the tables. `authenticated` selects are limited to the caller, and shared records require a live pairing plus an unrevoked grant. Direct writes from the browser role are not granted; changes go through security-definer functions that act as the signed-in user. The private schema `olh_private` holds invitation hashes, audit rows, and import lineage. Storage policies deny the Data API any access to the `olh-private-attachments` bucket.

`tests/fixtures/database/` holds older compatibility SQL used only by local tests. It is not part of the hosted migration history.

The checked-in `supabase/config.toml` is a local project (`our_little_health_local`) bound to loopback. Do not link it to a hosted project that already contains personal data.
