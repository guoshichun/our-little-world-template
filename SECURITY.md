# Security

Our Little Health is a private space for two people. Treat a deployment as confidential even though this template repository is public.

- Keep `.env`, `.env.local`, and hosting dashboards out of git. Commit `.env.example` only.
- Put the Supabase URL and publishable key in server environment variables (`OLH_*`). Do not expose them as `NEXT_PUBLIC_*` values. The service-role key, database URL, storage key, and attachment ticket key are server-only.
- Apply `supabase/migrations` before inviting anyone. Row Level Security is forced on profiles, pairings, health records, share grants, sleep rows, and attachments. A person can read their own rows. A partner can read a record only after an explicit, revocable share on that record.
- The attachment bucket `olh-private-attachments` is private. Browser clients cannot read those objects. The app proxies bytes after it checks the session.
- Anonymous sign-in is disabled. Email confirmation is required. Passwords must be at least 12 characters.
- Preview deployments are refused when they contain database or Auth credentials. Production stays off until `OLH_HOSTED_ENABLED=1` and the Supabase project ref in the URL matches `OLH_PRODUCTION_PROJECT_REF`.
- `OLH_DEMO=1` renders fictional in-memory records and will not start when any Supabase host, database URL, or hosting variable is set. It is not a connection to a deployed project.
- This repository ships with no production configuration and no real people. The names in demo mode are 示例甲 and 示例乙. Do not file public issues that include real names, health notes, files, or credentials.
- Before you rely on a deployment, snapshot the database and copy the private attachment objects separately. Restore both into a new project and check row counts, file sizes, and that a partner still sees only shared records. Keep passwords and storage keys out of that archive.

If you fork the app and store real data, rotate any key that was ever pasted into a shell history, log, or screenshot.
