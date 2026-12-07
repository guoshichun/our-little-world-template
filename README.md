# Our Little Health

A two-person health notebook for notes, sleep, and private files. Each person has an account. A partner sees a record only after you share that one record. This repository contains no real people.

![Fictional home screen](docs/demo/home.png)

## Preview with no database

Requires Node.js 24.

```bash
npm ci && OLH_DEMO=1 npm run dev -- --port 39943
```

Open http://127.0.0.1:39943. You are signed in as demo-a@example.com (“示例甲”). Records are invented and nothing is saved.

## Use your own Supabase project

Create a new empty project. In the SQL editor, run `supabase/migrations` in filename order. Copy `.env.example` to `.env.local` and set `OLH_SUPABASE_URL`, `OLH_SUPABASE_PUBLISHABLE_KEY`, and `OLH_AUTH_SITE_URL`. Leave `OLH_LOCAL_SUPABASE_URL` unset for a hosted project. For Vercel or Netlify, use the production variables in [Deploy](#4-deploy-to-vercel). Do not point this app at a project that already holds personal data.

## Features

- Email signup, confirmation, password reset, and sign-out. Anonymous login is off.
- One profile per confirmed account. Display names are chosen by the user.
- A two-person pairing with a short-lived invitation code. Unpairing removes the partner's access and keeps each person's own data.
- Health records: notes, metrics, symptoms, medication, visits, and sleep. You can edit or delete your own rows.
- Per-record sharing. A partner sees only the records you grant, and you can revoke a grant.
- Structured sleep with day, week, and month ranges.
- Private attachments (PDF, JPEG, PNG, WebP, up to 3 MiB) served through the app, not through a public storage URL.
- Row Level Security on the tables that hold people, records, shares, sleep, and files.

## Tech stack

- Next.js 16 and React 19
- Supabase Auth, Postgres, and Storage
- Node.js 24
- Tailwind CSS 4

## More screens

The screenshots below are the local demo with no database connected. Names are 示例甲 and 示例乙.

![Home on a narrow screen](docs/demo/home-mobile.png)
![Records](docs/demo/records.png)
![Sleep](docs/demo/sleep.png)
![Profile](docs/demo/profile.png)
![Pairing](docs/demo/pairing.png)

## Setup

### 1. Create a Supabase project

Create a new project in any region. Do not point this app at a project that already stores personal data.

In the SQL editor, run the files in [`supabase/migrations`](supabase/migrations) in filename order. See [migrations/README.md](supabase/migrations/README.md) for what each file does and how access is limited.

In Authentication → Providers, keep email enabled and anonymous sign-ins disabled. Turn on email confirmations. Set the site URL to the origin where this Next.js app runs, and add `<that-origin>/auth/confirm` to the redirect allow list. The local templates in `supabase/templates/` match those routes.

For a fully local stack, install the [Supabase CLI](https://supabase.com/docs/guides/cli) and Docker, then from this directory run `supabase start`. The checked-in [`supabase/config.toml`](supabase/config.toml) uses loopback ports: API `39941`, database `39942`, app site URL `39943`, Mailpit `39944`.

### 2. Configure environment variables

```bash
cp .env.example .env.local
```

The local URL values already match `supabase/config.toml`. Replace `your-publishable-or-anon-key`. When you deploy, uncomment the production group and replace each `your-...` value. Local development needs:

| Variable | Purpose |
| --- | --- |
| `OLH_DEPLOYMENT_TIER` | `development` on your machine |
| `OLH_ACCOUNT_MODE` | `independent` |
| `OLH_SUPABASE_URL` | Loopback API URL, same value as `OLH_LOCAL_SUPABASE_URL` |
| `OLH_SUPABASE_PUBLISHABLE_KEY` | The publishable or local anon key from `supabase status` |
| `OLH_AUTH_SITE_URL` | The origin you open in the browser, such as `http://127.0.0.1:39943` |

Leave production variables unset until you deploy. Never commit `.env.local`.

With demo mode off, this template accepts a Supabase project you create. For local `supabase start`, set both URL fields to the same loopback address. To use your own hosted project from a laptop instead, set `OLH_SUPABASE_URL` to `https://<your-ref>.supabase.co`, set the publishable key and `OLH_AUTH_SITE_URL`, and leave `OLH_LOCAL_SUPABASE_URL` unset. Demo mode cannot be combined with those variables. Identifiers from the deployment this template was copied from are rejected; create a new project.

### 3. Run locally

```bash
npm ci
npm run dev -- --port 39943
```

Open `http://127.0.0.1:39943/login`. Without Supabase configured, the form explains that sign-in is not ready.

The one-command preview is in [Preview with no database](#preview-with-no-database). It signs in as `demo-a@example.com` (“示例甲”) and shows invented notes, a shared record from “示例乙”, a week of sleep, and one placeholder attachment name. Nothing is saved, and the process refuses to boot if a Supabase URL, key, or hosting variable is set. The attachment row is a label only. It is not a photograph or a medical file.

A new project does not need old sleep history. `npm run import:legacy-sleep` is an optional local import for a file you prepare yourself.

With your own local Supabase, register two example accounts (Mailpit shows the confirmation mail), confirm them, and pair them from **双人配对**. Add a record titled `Sample note`.

Useful checks:

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

### 4. Deploy to Vercel

1. Push this repository to the Git host you control and import it as a new Vercel project. Framework preset: Next.js. Install command: `npm ci`. Build command: `npm run build`. Node.js 24.
2. Create a separate Supabase project for production and apply the same migrations.
3. In Vercel, set Production environment variables only (not Preview):

   - `OLH_DEPLOYMENT_TIER=production`
   - `OLH_HOSTED_ENABLED=1`
   - `OLH_ACCOUNT_MODE=independent`
   - `OLH_PRODUCTION_PROJECT_REF` = that project's 20-character ref
   - `OLH_SUPABASE_URL` = `https://<that-ref>.supabase.co`
   - `OLH_SUPABASE_PUBLISHABLE_KEY` = the publishable key
   - `OLH_AUTH_SITE_URL` = your HTTPS app origin, which must be different from the Supabase URL
   - `OLH_VERCEL_PROJECT_ID` = the Vercel project id (`prj_...`), matching the platform's `VERCEL_PROJECT_ID`

4. Set the Supabase site URL and redirect allow list to that same HTTPS origin.
5. Preview deployments must not receive database or Auth secrets. The app refuses to boot a preview that has them.
6. Private attachments in production also need a scoped database role, the pooler connection string, the database CA certificate, a server storage key, and a 64-character hex ticket key. Names are listed in `.env.example`. Create that database login yourself; the migrations do not store its password. Keep these values in the server environment only. The app starts without those variables; set all of them together before uploading files.

Netlify uses the same Supabase variables. The platform sets `NETLIFY=true` and `CONTEXT=production`. Set `URL` and `OLH_AUTH_SITE_URL` to the same HTTPS origin. A Netlify project does not need `OLH_VERCEL_PROJECT_ID`. Preview environments, on Vercel or Netlify, must not receive database or Auth secrets.

Production needs a new Supabase project, the three migrations, and the variables in `.env.example`. Preview deployments must not receive database or Auth secrets. Details are in [SECURITY.md](SECURITY.md).

## Security

Read [SECURITY.md](SECURITY.md) before you store anything real.

- Secrets stay in the host's environment, not in the browser and not in git.
- Row Level Security is on and forced. Partners do not get a shared password or a shared inbox; they each have an account, and sharing is per record.
- The attachment bucket is private. The browser never receives a storage key.
- `robots.txt` asks crawlers not to index the site, and responses send `noindex`.
- Production will not start unless the Supabase ref in `OLH_SUPABASE_URL` matches `OLH_PRODUCTION_PROJECT_REF`.

## Project layout

- `src/app` — routes for login, pairing, records, sleep, and the attachment proxy
- `src/features` — account actions, record commands, sleep, and files
- `supabase/migrations` — empty-schema SQL with access policies
- `public/placeholder.svg` — neutral illustration, not a photograph

## License

[MIT](LICENSE)

## 中文简介

这是一个给两个人用的私人健康小站模板，适合一对伴侣各自注册、互相配对，然后记下睡眠、随记和私人附件。界面是奶油色和浅棕色。仓库里没有真实姓名、照片、日期或密钥，数据库迁移也不会写入示例人物。

本地需要 Node.js 24。只想看界面时，运行 `OLH_DEMO=1 npm run dev -- --port 39943`，不要填写任何 Supabase 地址。演示账号是 demo-a@example.com，记录全部虚构。要接上你自己的空数据库时，再复制 `.env.example` 为 `.env.local`，执行 `supabase/migrations` 里的 SQL。不要把 service role、数据库密码或真实记录提交到 Git。
