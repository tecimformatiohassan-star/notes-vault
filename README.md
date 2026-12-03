# Notes Vault

A glassmorphic study-notes library: **only the owner can upload, everyone can download.**
Notes are organised by subject and semester, searchable, and served from private storage.

- Frosted glass UI — aurora background, blur, inner-light borders, responsive down to phones
- Email + password owner account (no public registration at all)
- Drag & drop uploads with per-file progress, edit and delete
- Public search, subject chips, semester filter and sorting
- Private bucket — downloads are proxied by the server, so nothing is hotlinkable
- Runs locally with zero services, deploys free on Render + Neon + Cloudflare R2

![Notes Vault library](docs/preview.jpg)

<p align="center"><sub>Owner dashboard</sub></p>

![Owner dashboard](docs/admin.jpg)

---

## Quick start

Requires **Node 24+**.

```bash
cd notes-site
npm install
npm start
```

Open <http://localhost:4173>. The `.env` file already contains a local owner:

```
owner@notes.local  /  notes1234
```

> Change `OWNER_EMAIL` / `OWNER_PASSWORD` in `.env` before exposing the site to anyone.

Local mode uses SQLite (`data/notes.db`) and the local disk (`data/uploads/`) — no accounts,
no internet required. Run `npm test` for the end-to-end smoke suite.

---

## How it works

```
Browser ──▶ Express (Render) ──▶ Postgres (Neon)   notes + owner + sessions
                   │
                   └──────────▶ R2 bucket          the actual files
```

The bucket stays private. `GET /api/notes/:id/download` streams the file through the server
and increments the download counter. Uploads are accepted only with a valid owner session.

### Project layout

```
notes-site/
  server.js                app bootstrap, security headers, routes
  src/env.js               tiny .env loader
  src/db.js                Postgres / SQLite adapter + schema
  src/auth.js              scrypt hashes, sessions, cookies, rate limit
  src/storage.js           local disk / Cloudflare R2 adapter
  src/routes/auth.js       login, logout, me, change password
  src/routes/notes.js      list, meta, upload, edit, delete, download
  public/                  glass UI (no build step)
  test/smoke.js            end-to-end test that boots its own server
  .env.example
  render.yaml              Render Blueprint
```

---

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4173` | HTTP port |
| `NODE_ENV` | `development` | Set `production` on the host (enables Secure cookies + HSTS) |
| `OWNER_EMAIL` | — | Owner email, used only when the owner table is empty |
| `OWNER_PASSWORD` | — | Owner password (min 8 chars), used only on first boot |
| `DATABASE_URL` | — | Neon/Postgres connection string. Unset → local SQLite |
| `STORAGE_DRIVER` | auto | `s3` or `local`. Auto-detects S3 when all storage vars exist |
| `S3_ENDPOINT` | — | Supabase Storage, R2 or any S3-compatible endpoint |
| `S3_REGION` | `auto` | Bucket region (Supabase requires the project region, e.g. `ap-south-1`) |
| `S3_ACCESS_KEY_ID` | — | Storage access key |
| `S3_SECRET_ACCESS_KEY` | — | Storage secret |
| `S3_BUCKET` | — | Bucket name (keep it private) |
| `R2_ACCOUNT_ID` / `R2_*` | — | Cloudflare R2 alternative to the `S3_*` names |
| `MAX_UPLOAD_MB` | `100` | Per-file upload cap |
| `DATA_DIR` | `./data` | Local DB + uploads folder (ignored when using Postgres/S3) |
| `COOKIE_SECURE` | auto | Force `Secure` cookies behind TLS |

Accepted files: PDF, DOC/DOCX, PPT/PPTX, XLS/XLSX, TXT, MD, CSV, ZIP, JPG, PNG, WEBP.
Magic bytes are checked so a renamed `.exe` cannot sneak through.

---

## Deploy free (Render + Supabase)

Two free accounts, no credit card. Supabase gives you both the Postgres database and the
file bucket, so you don't need a separate storage provider.

### 1. Database + files — Supabase

1. Create a project at <https://supabase.com> (free tier, choose a region near you).
2. Click **Connect** → **Direct** → choose **Session pooler**, then copy the URI and replace
   `[YOUR-DATABASE-PASSWORD]` with your database password. That is `DATABASE_URL`.
   Use the pooler because direct connections are IPv6-only and Render is IPv4.
3. **Storage → New bucket** → name it `notes`, keep it **private**.
4. **Storage → S3** → copy the **endpoint** and **region**, then **New access key** and note
   the **access key ID** and **secret access key** (the secret is shown once).
   The endpoint looks like `https://<PROJECT-REF>.storage.supabase.co/storage/v1/s3`.
5. The free plan caps a single object at **50 MB**, so set `MAX_UPLOAD_MB=50`.

### 2. App — Render

Render deploys from a GitHub repo, so push this folder first:

```bash
git init && git add . && git commit -m "notes vault"
# create an empty repo on github.com, then:
git remote add origin https://github.com/<you>/notes-vault.git && git push -u origin main
```

Then either:

- **Blueprint:** Render → New → Blueprint → pick the repo (it reads `render.yaml`), or
- **Manual:** New → Web Service → Runtime Node → Build `npm ci` → Start `npm start`
  → Health check path `/api/health` → plan **Free**.

Add the environment variables from the table above. Minimum production set:

```
NODE_ENV=production
OWNER_EMAIL=you@example.com
OWNER_PASSWORD=a-long-password
DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-1-<region>.pooler.supabase.com:5432/postgres
STORAGE_DRIVER=s3
S3_ENDPOINT=https://<ref>.storage.supabase.co/storage/v1/s3
S3_REGION=<project-region>
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_BUCKET=notes
MAX_UPLOAD_MB=50
```

Deploy, then sign in at `/login`. The owner account is created automatically on first boot
(only when the `owners` table is empty).

> **Free tier note:** Render free web services sleep after ~15 min idle, so the first visit
> afterwards takes ~30–60 s. Supabase free storage is 1 GB and pauses after a week of no
> activity. Railway works too if you prefer no cold starts.

### Instant public link (no account)

For a temporary public URL while your computer is on:

```bash
npm start        # terminal 1
npm run tunnel   # terminal 2 — prints https://<random>.trycloudflare.com
```

The tunnel proxies to `http://localhost:4173` and stops working when the terminal closes or
the machine sleeps — use the Render setup for a permanent site.

If `npm run tunnel` fails with `failed to request quick Tunnel`, your network is blocking
Cloudflare's quick-tunnel API. Use the Tunnelmole fallback instead:

```bash
npx tunnelmole 4173
```

It prints a `https://<random>.tunnelmole.net` URL with the same lifetime.

### Alternative storage — Cloudflare R2

Any S3-compatible bucket works. For R2, create a private bucket and an Object Read & Write
token, then use `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
(or the equivalent `S3_*` names). R2's free tier has 10 GB storage and zero egress fees.

### Alternative database — Neon

<https://neon.tech> also has a free Postgres tier. Copy the **pooled** connection string
into `DATABASE_URL` (it already includes `sslmode=require`).

## Deploy free (Render + Neon + R2) — legacy steps

### 1. Postgres — Neon

1. Create a project at <https://neon.tech> (free tier).
2. Copy the **pooled** connection string.
3. That value is `DATABASE_URL` — it already includes `sslmode=require`.

### 2. File storage — Cloudflare R2

1. Cloudflare dashboard → **R2** → **Create bucket** (e.g. `notes-vault`). Leave it private.
2. **Manage R2 API Tokens** → create token with **Object Read & Write**, scoped to that bucket.
3. Note the **Access Key ID**, **Secret Access Key**, and your **Account ID**.
   The S3 endpoint is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.

R2's free tier includes 10 GB storage and zero egress fees.

### 3. App — Render

Push this folder to a GitHub repo, then either:

- **Blueprint:** Render → New → Blueprint → pick the repo (it reads `render.yaml`), or
- **Manual:** New → Web Service → Runtime Node → Build `npm ci` → Start `npm start`
  → Health check path `/api/health`.

Add the environment variables from the table above. Minimum production set:

```
NODE_ENV=production
OWNER_EMAIL=you@example.com
OWNER_PASSWORD=a-long-password
DATABASE_URL=postgresql://...neon.tech/neondb?sslmode=require
STORAGE_DRIVER=r2
R2_ACCOUNT_ID=...
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
R2_BUCKET=notes-vault
```

Deploy, then sign in at `/login` with the owner credentials. The owner account is created
automatically on first boot (only when the `owners` table is empty).

> **Free tier note:** Render free web services sleep after ~15 min idle, so the first visit
> afterwards takes ~30–60 s. Files live in R2, so sleeping or redeploying loses nothing.
> Railway works too if you prefer no cold starts.

### Forgot the password?

Open the Neon SQL editor and run `DELETE FROM owners;` (plus `DELETE FROM sessions;`),
set a new `OWNER_PASSWORD`, and redeploy. Or sign in and use **Security → change owner
password** in the dashboard.

---

## API

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | public | Health probe |
| `GET` | `/api/stats` | public | Note/download/subject totals |
| `GET` | `/api/notes` | public | `?q=&subject=&semester=&sort=newest|downloads|az|oldest` |
| `GET` | `/api/notes/meta` | public | Subjects, semesters, upload limit |
| `GET` | `/api/notes/:id/download` | public | Streams file, supports `Range`, counts download |
| `POST` | `/api/notes` | owner | Multipart: `file`, `title`, `subject`, `semester`, `description`, `pages` |
| `PATCH` | `/api/notes/:id` | owner | Edit metadata |
| `DELETE` | `/api/notes/:id` | owner | Delete note + stored file |
| `POST` | `/api/auth/login` | public | Email + password, rate limited |
| `POST` | `/api/auth/logout` | owner | Ends session |
| `GET` | `/api/auth/me` | public | Current owner or `null` |
| `POST` | `/api/auth/password` | owner | Change password, signs out other devices |

## Security notes

- Passwords hashed with **scrypt** (N=16384, r=8, p=1), compared in constant time.
- Session tokens are random 32-byte values; only their SHA-256 hashes are stored.
  Cookie is `HttpOnly`, `SameSite=Lax`, `Secure` in production, 7-day expiry.
- Login limited to 5 attempts per 15 minutes per IP.
- State-changing requests must be same-origin (`Sec-Fetch-Site` + `Origin` checks).
- Strict CSP, `X-Frame-Options: DENY`, `nosniff`, no directory listing.
- Uploads: extension allowlist, magic-byte validation, UUID storage keys, sanitised names.
- Private bucket, downloads proxied by the app (no direct object URLs).

## Tests

```bash
npm test
```

Boots a throwaway server on port `4199`, then verifies: health, public page, anonymous
upload blocked, bad login rejected, owner login + cookie, upload, search, metadata,
download, range request, edit, CSRF block, delete, logout, and post-logout upload block.

## License

MIT — do what you like with it.
