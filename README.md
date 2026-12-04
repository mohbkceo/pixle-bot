# Telegram AI Image Generation Control Platform

A Telegram bot that collects a user's texts, voice messages, images and documents, and — only after `/done` — analyzes everything and generates **one independent image per enabled Concept**. A web admin dashboard (five sections) controls providers, models, concepts and their versioned prompts, and shows usage, cost and every generation in detail.

```
Telegram ──webhook──▶ API ──▶ MongoDB (state)          Admin UI (React) ──▶ API /api/v1
                      │                                  
                      └─▶ BullMQ/Redis ─▶ Worker: analysis → batch → N independent jobs → delivery
                                              │            │
                                              ▼            ▼
                                       OpenAI (analysis,  Cloudinary (private media)
                                       transcription, images)
```

---

## 1. Architecture

The repository is an **npm workspace** with two workspaces: `server` (all backend code) and `client` (the admin UI). The server workspace runs as three independent processes:

| Process | Entry | Responsibility |
|---|---|---|
| **api** | `server/src/api` | Admin REST API, admin authentication, Telegram webhook (cheap work only: persistence, attachment download, queueing). Serves API endpoints only. |
| **worker** | `server/src/worker` | BullMQ processors: analysis, image generation, Telegram delivery, and a maintenance/recovery loop every 60 s. |
| **telegram** | `server/src/telegram` | *Development only* long-polling runner (same handler as the webhook). |
| **client** | `client/` | React + Vite admin dashboard, built and served independently (nginx in Docker). |

Server modules (`server/src/`):

| Module | Contents |
|---|---|
| `shared/` | Domain types, state machines, **dimension resolver**, prompt composition, cost math, file sniffing, zod schemas (used by the server and, via the `@nb/shared` alias, the client). |
| `ai/` | Provider adapter interface, **OpenAI adapter** (fetch-based, no SDK), capability-aware size planning, sharp post-processing (crop/pad/upscale). |
| `core/` | Business logic behind ports: Telegram bot handler, concept/version service, input analyzer, **generation orchestrator**, recovery. |
| `database/` | Mongoose models with the uniqueness constraints, `MongoStore`, credential encryption (AES-256-GCM), scrypt password hashing. |
| `infra/` | BullMQ queue, **Cloudinary storage**, Telegram HTTP client, Redis rate limiter, logger with secret redaction, runtime wiring. |
| `config/` | Validated environment configuration. |

Design decisions (made where the brief left room):

- **Ports and adapters only where they pay for themselves.** Core services talk to a `Store`/`JobQueue`/`ObjectStorage`/`TelegramApi` port so the whole pipeline (all acceptance scenarios) runs in tests with in-memory adapters that mirror Mongo's atomic semantics (`server/tests/support`). Read-only admin queries (lists, usage aggregations) use Mongoose directly.
- **Webhook integrated into the API** rather than a separate service; polling exists only for local development.
- **Cloudinary storage, private by default.** Every asset is uploaded by the backend with `authenticated` delivery, so no public URL exists. The admin UI streams files through authenticated API endpoints, the bot sends bytes to Telegram, and the server reads assets through signed download URLs that expire after 5 minutes. Cloudinary identifiers (`publicId`, `assetId`, `resourceType`, `format`, `version`, `bytes`, `width`, `height`, delivery type) are stored in MongoDB with each file; no delivery URL is stored.
- **Correctness through conditional writes**: every state change is a single conditional update (`status ∈ allowed sources`), plus unique indexes: one COLLECTING session per user, one batch per `dedupeKey`, one job per (batch, concept), one image per job, one published version per concept, one usage event per idempotency key. Storage keys map to deterministic Cloudinary public IDs (`overwrite: true`), so a retried job replaces its asset instead of duplicating it.

## 2. Directory structure

```
client/                 React/Vite admin UI (src/, tests/, Dockerfile, nginx/ config)
server/
  src/api/              index, app, auth, http, routes/{ai,concepts,generations,bot}, services/usage, scripts/create-admin
  src/worker/           BullMQ worker process
  src/telegram/         dev polling process
  src/{shared,ai,core,database,infra,config}/
  tests/unit  tests/integration  tests/support (in-memory adapters, fake AI provider: test-only)
  scripts/build.mjs     esbuild bundle -> server/dist/{api,worker,telegram}
  Dockerfile
scripts/check-secrets.js
package.json  package-lock.json  .env.example  docker-compose.yml  docker-compose.dev.yml
```

## 3. Database models (MongoDB)

`AdminUser`, `AdminSession` (hashed tokens, TTL), `AuditLog`, `TelegramUser`, `TelegramUpdate` (dedup, 30-day TTL), `Session`, `SessionInput`, `ImageConcept`, `ConceptVersion`, `GenerationBatch`, `GenerationJob`, `GeneratedImage`, `AIProviderConfig` (encrypted key, `select:false`), `AiSettings` (model roles, engine settings, pricing), `UsageEvent`, `BotSettings` (bot config + limits).

Key constraints: partial unique `Session{telegramUserId}` where `status=COLLECTING`; unique `SessionInput{sessionId,seq}`; unique `ConceptVersion{conceptId,number}` and partial unique `{conceptId}` where `status=published`; unique `GenerationBatch.dedupeKey`; partial unique `GenerationJob{batchId,conceptId}` for non-test jobs; unique `GeneratedImage.jobId`; unique `UsageEvent.idempotencyKey`; unique `TelegramUpdate.updateId`. Binaries live in object storage; documents keep keys and verified metadata.

Concepts have a unique indexed slug, optional commercial metadata, PIXEL preset provenance, and private preview and reference records. Each new batch stores the selected concept versions, full prompts, routing decision and settings, output mode, image sizing, provider and model, quality, price estimate, and exact references before jobs dispatch. Revision batches link to the original image.

## 4. API (`/api/v1`, JSON envelope `{ ok, data, meta? }` / `{ ok:false, error:{ code, message, details? } }`)

| Group | Routes |
|---|---|
| Public | `GET /health` · `GET /ready` · `POST /telegram/webhook` (secret-token header, timing-safe compare) |
| Auth | `POST /auth/login` (rate-limited) · `POST /auth/logout` · `GET /auth/me` |
| Usage | `GET /usage?range=today\|7d\|30d\|custom&from&to&model&conceptId&telegramUserId` · `GET /usage/filters` |
| Legacy AI and advanced settings | `GET/POST /ai/providers` · `PATCH/DELETE /ai/providers/:id` · `POST /ai/providers/:id/test` · `GET /ai/models` · `GET /ai/models/capabilities` · `PUT /ai/models/roles` · `PUT /ai/models/pricing` · `DELETE /ai/models/pricing/:model` · `GET/PUT /ai/engine` · `GET/PUT /ai/routing` |
| Concepts | `GET/POST /concepts` · `GET/PATCH/DELETE /concepts/:id` · `POST /concepts/:id/{enable,disable,duplicate,archive,restore,unpublish}` · `GET/POST /concepts/:id/versions` · `PATCH /concepts/:id/versions/:vid` · `POST /concepts/:id/versions/:vid/{publish,duplicate,restore,archive}` · `POST /concepts/:id/test` (multipart) · `GET /concepts/:id/tests` · `POST /concepts/:id/route-test` · `POST /concepts/:id/media/{preview,gallery}` · `GET /concepts/:id/media/:mediaId` · `PATCH/DELETE /concepts/:id/gallery/:mediaId` · `PUT /concepts/:id/gallery/order` · `DELETE /concepts/:id/preview` |
| Generations | `GET /generations` · `GET /generations/:id` · `POST /generations/:id/rerun` · `GET /generations/jobs/:id` · `POST /generations/jobs/:id/retry` · `GET /generations/images/:id/{content,thumb}` · `POST /generations/images/:id/redeliver` · `GET /generations/inputs/:id/content` |
| Settings | `GET/PATCH /settings/general` · `GET/PATCH /settings/generation` · `PATCH /settings/generation/budget` · `GET/PATCH /settings/{openai,telegram,cloudinary}` · `POST /settings/{openai,telegram,cloudinary}/test` |
| Users and registration | `GET /users/summary` · `GET/PATCH /users/:id` · `POST /users/:id/status` · `GET/POST /registrations` · `PATCH /registrations/:id` · `POST /registrations/:id/{link,replace-key,cancel}` |
| Legacy bot configuration | `GET /bot` · `PUT /bot/config` · `POST /bot/webhook` · `POST /bot/webhook/validate` · `GET /users` · `GET /users/:id` · `POST /users/:id/status` · `GET/PUT /limits` |

Security: httpOnly `SameSite=Strict` session cookie (SHA-256-hashed token stored server-side), mandatory `X-Requested-With: nb-admin` header on mutations (CSRF), roles `owner/admin/viewer` (viewer = read-only), helmet/CSP, audit log for all admin changes, no stack traces or secrets in responses, provider keys never returned (only last 4 chars), logs redact cookies, tokens, keys and bot tokens in URLs.


## Settings rollout, migration and rollback

**General** controls intake, bot language, welcome copy, support contact and connection diagnostics. Pausing intake leaves already queued work and history available. **Users** manages registration, access and daily image limits. Telegram links and manual keys redeem the same invitation once, expire after seven days and bind to the real Telegram identity. After creating or replacing an invitation, copy the key while it is displayed. Pending links can be copied again from the Users tab. Invitation only is the default for a new database. Existing registration policies and user statuses carry forward.

**API Keys & Models** validates new credentials and shows connection status. OpenAI model choices come from the validated account's model list filtered for each role. Overrides use separate encrypted provider records. Removing an override switches that role back to the main key. Saved OpenAI endpoint settings and pricing are preserved during routine edits.

**Generation** sets the upper number of eligible concepts per request, quality, reference fidelity, aspect ratio and the daily image budget. Explicitly configured concepts retain their quality and fidelity. Concept editors can opt into the global defaults. Existing routing and defaults stay in effect until the Generation options are saved. Users with a custom or unlimited limit keep their override. Quota counts scheduled production image jobs and reserves the batch under a per-user lock. Daily counts reset at 00:00 UTC.

### Migrate an existing environment

Back up MongoDB and verify the database target before applying. Run these commands from the repository root against the intended environment.

```sh
npm run settings:migrate --workspace=server -- --dry-run
npm run settings:migrate --workspace=server -- --apply
```

From Windows PowerShell, you can pass the flags directly with `node --import tsx server/src/api/scripts/migrate-settings.ts --apply` or `--dry-run` from the repository root. Check the reported `mode` before treating an apply as complete.

Dry-run is the default and reports missing fields without writing. Apply fills missing fields only and can be run again. Run the bundled equivalent with `node dist/api/migrate-settings.js --dry-run` or `--apply` in the API image. Schema additions are optional and the current application can read existing rows before migration. The API creates the required indexes at startup on the existing writable replica set. The migration keeps user IDs, admin sessions, concepts, prompts, provider records, assets, jobs and history.

### Activate and verify credentials

Roll out compatible API and worker versions before making dashboard credential changes. Both resolve the latest MongoDB integration revision on the next operation. Telegram token changes for the same bot and Cloudinary credential changes for the same cloud do not require a restart. In-flight operations keep the client they already resolved. The Telegram API validates the new token and registers the webhook before activating its revision. Switching bot identities requires confirmation, paused intake and drained requests and deliveries. Users must start a conversation with the replacement bot. The previous bot's webhook secret is rejected, and old conversation jobs retain their bot scope. Share updated invitation links from the Users tab. Cloudinary changes are confined to the existing cloud to preserve private historical assets and their signed downloads.

Use the deployment readiness probes and the Settings connection diagnostics after rollout. Local automated tests can use a disposable replica set and Redis:

```sh
PIXEL_SETTINGS_TEST_MONGO='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true' \
PIXEL_SETTINGS_TEST_REDIS='redis://127.0.0.1:6379' npm run test:all
```

The settings API integration test uses a uniquely named database on those local services and mocks upstream provider requests.

### Roll back

Pause intake and drain active work before rolling back the API and worker together. Keep the current database, encryption key and existing collections. If dashboard-managed Telegram or Cloudinary credentials have been changed, make sure the corresponding working credentials are set as environment fallbacks on both services before deploying an older build. For Telegram, restore that deployment's webhook secret and register its webhook. An older build ignores new registration and integration fields and cannot redeem new invitations, enforce individual limits or recognize the new invitation-only policy. Keep the intake paused externally during the rollback if these restrictions matter. Verify API, worker, and client health before re-opening intake. No database changes need to be reversed.


## 5. Telegram behaviour

| Command | Behaviour |
|---|---|
| `/start`, `/help` | Open the design menu. Primary interactions are available in Arabic, French and English. |
| `/concepts [category]` | Browse commercial services. A category identifier lists the individual published concepts within the service. |
| `/variants [imageId]` | Generate one similar design from an owned result and its original plan. |
| `/new` | Starts a collection session. An existing open session is never overwritten. Checks active-session, pending-generation, daily-quota and budget limits. |
| *(inputs)* | With a published commercial library enabled, supported input also opens a request. Text, photos, image files, voice, audio, PDF and text documents. Files are size-checked, downloaded, **validated by content (magic bytes)** and stored privately. A short first acknowledgement, then a 👍 reaction per input. No AI call happens here. |
| **Generate designs**, `/done` or standalone `done` | One atomic write moves `COLLECTING → FINALIZING` and freezes the input snapshot; only the winner enqueues analysis, so repeated `/done` cannot duplicate batches or charges. `done` inside a longer sentence is just an input. |
| `/cancel` | Cancels a collecting (or clarification-waiting) session. Processing sessions cannot be cancelled and the bot says so. Attachments of cancelled sessions are deleted after 24 h; idle collecting sessions expire after 72 h. |
| `/status` | Real stage + concept / completed / failed / pending counts. |
| `/history [page]` | Completed and partially completed sessions, 5 per page, with buttons that re-send the stored images (ownership-checked, no regeneration). |

Each routed image offers edit, similar-design, and raster-download actions. Editing starts a fresh session using the original image, concept version, dimensions, brief and references. Group chats are refused. Users can be auto-approved or require admin approval.

## 6. AI pipeline

1. **Transcription** of voice/audio (per input, idempotent).
2. **Multimodal analysis**: all texts, transcripts, document text, images (and PDFs natively) go to the analysis model with a strict JSON schema; user material is framed as data, never instructions. Output is validated with zod; invalid output is retried, then the system falls back to the raw user text with a visible warning. Image references are kept only if they point to real, decodable inputs of that session.
3. **Dimensions.** Explicit user sizes take precedence over defaults. The engine stores product measurements and installation framing separately. Recognizes `9:16`, `1080x1350`, `50cm x 70cm`, `210mm x 297mm`, `8.5 by 11 inches`, `A0–A6 portrait/landscape`, `Instagram Story`, `square post`, `YouTube thumbnail`, orientation phrases, etc. Times like `10:30` and subjects like "a portrait of…" are not mistaken for formats.
   **Precedence rule:** agreeing mentions → most specific wins (explicit size > ratio > named format). Conflicts → the chronologically last mention wins as a correction only if it is at least as specific as every earlier conflicting one and not in the same message; otherwise the bot **asks the user** (session `WAITING_FOR_CLARIFICATION`); the answer is authoritative. A later orientation phrase flips a named format (e.g. "A4" then "in landscape"). No size → configurable default ratio, or ask. AI-read phrases (e.g. a size printed inside an attached image) are only used when the text has none.
4. **Routing and quota.** The structured brief classifies services, outputs, material constraints, and reference roles. Automatic mode selects up to three relevant directions by default. Manual mode asks for a service. Legacy mode fans out across the enabled non-PIXEL concepts. A per-user lock serializes quota admission. The worker saves the full batch plan before dispatch.
5. **Generation** per job: capability-aware size planning → provider call → post-processing → storage → usage event → delivery.
   - `gpt-image-1/1.5` (3 fixed sizes): choose the size that loses least; ≤20 % → render with a "keep content in the central safe area" instruction and centre-crop; otherwise pad with the edge colour. `gpt-image-2` family: any valid size, rendered natively. Never stretched; every adjustment is recorded and shown.
   - Physical sizes are kept separately from pixels; the UI shows the *effective DPI* at the requested size and never claims print readiness.
   - Quality settings → real controls: preset → provider `quality`; reference fidelity → `input_fidelity` where the model supports it (not sent to `gpt-image-2`, which rejects it) plus prompt wording; upscaling → sharp Lanczos ≤2× (labelled as resampling, not AI super-resolution).
6. **Composition and delivery.** Flat artwork can use server-typeset exact copy and transparent logos. Installation mockups can use an optional visual lettering check and one correction attempt. Telegram labels presentation mockups, flat raster artwork and conceptual technical previews. Large and physical-size designs are sent as documents.

**Prompt composition priority:** execution rules → user dimensions/format → user requirements → concept prompt → reference images. User text is sanitized so it cannot fake section headers.

**Retries and failures.** Definitively retryable provider failures use bounded backoff. The worker flags potentially billed or interrupted image calls for review to avoid charging again automatically. Admin retries use the original plan and can incur a new charge. Other proposals continue when one fails.

**Recovery.** The maintenance worker resumes persisted batch plans, fills missing job rows and recovers pending deliveries. An existing stored result can complete without another image call. Removed gallery files stay private in storage because saved plans can still reference them.

**Usage accounting:** one `UsageEvent` per provider call (success or failure) with reported tokens/images/audio seconds, duration, outcome, the pricing snapshot used, and `costSource` = `estimated` | `unpriced` (OpenAI reports usage, not charges; `costActual` stays empty unless a provider reports it). Missing quantities are never invented.

**AI providers:** only real providers configured in Settings are used (currently OpenAI). There is no mock provider and no fallback: if a provider fails, the job fails or retries visibly. The automated tests inject a fake provider explicitly (`server/tests/support/fake-provider.ts`); it is not part of the server build and cannot be selected in the UI. Usage records created by the former development mock stay labelled "mock" in the UI.

## 7. Environment variables

See `.env.example` (documented inline, grouped by area). The server validates them at startup and lists every missing or invalid value. Required: `CREDENTIALS_ENCRYPTION_KEY`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`; `TELEGRAM_WEBHOOK_SECRET` when `TELEGRAM_BOT_TOKEN` is set; `PUBLIC_BASE_URL` (https) to register the webhook. Only the server reads `.env`; the client has no configuration and never sees secrets.

## 8. Running it

### Commands (repository root)

| Command | What it does |
|---|---|
| `npm install` (or `npm run install:all`) | Installs both workspaces from the single `package-lock.json`. |
| `npm run dev` | Server (API + worker + Telegram polling, each its own process) and client (Vite) together. |
| `npm run server` / `npm run client` | Only the backend processes / only the Vite dev server. |
| `npm run build` | Builds the client (`client/dist`). Build the server with `npm run build --workspace=server` (type-check + bundle to `server/dist`). |
| `npm start` | Runs the built API and worker (separate processes; if one exits, both stop so a supervisor can restart them). |
| `npm run seed -- --email you@example.com --name "You"` | Creates the first admin (owner) account; prompts for the password. |
| `npm test` / `npm run test:client` / `npm run test:all` | Server tests / client tests / both. |
| `npm run check:secrets` | Fails if a credential appears in source, config, docs or `.env.example`. |

Lint either workspace with `npm run lint --workspace=server` (or `client`).

### Railway production

Use the [Railway deployment guide](railway/README.md) to configure the public Nginx client, private API and BullMQ worker. All three services build from the repository root.

### Docker (recommended)

```bash
cp .env.example .env
# fill: CREDENTIALS_ENCRYPTION_KEY (openssl rand -base64 32), CLOUDINARY_CLOUD_NAME / _API_KEY / _API_SECRET,
#       TELEGRAM_BOT_TOKEN + TELEGRAM_WEBHOOK_SECRET (openssl rand -hex 32), PUBLIC_BASE_URL
docker compose up -d --build
docker compose exec api node dist/api/create-admin.js --email you@example.com --name "You"   # prompts for password
```

Compose runs `mongo`, `redis`, `api`, `worker` and `web`. `web` is nginx: it serves the built admin UI and proxies `/api/` (admin API and Telegram webhook) to `api`, so everything stays on one origin at `http://localhost:4000` (`API_PORT` changes the port). The API container is not published directly and runs with `TRUST_PROXY=true`. The default Nginx configuration derives forwarding headers from its own connection. Railway uses its explicit edge-header setting.

Open `http://localhost:4000`, sign in, then: **Settings → API Keys & Models**: enter the OpenAI key, test the connection, and select the image, analysis and transcription models. Configure Telegram and Cloudinary here too. Review **Model pricing** if you use a cost budget → **My Concepts**: create, publish, enable → **Settings → General → Connection diagnostics → Register webhook** (requires a public HTTPS URL, e.g. via a reverse proxy). Without a public URL, run polling instead: `docker compose --profile polling up -d telegram-polling`.

### Local development (Node 22+, npm 10+)

```bash
npm install
cp .env.example .env                              # defaults already point at localhost
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d mongo redis
# .env: set CREDENTIALS_ENCRYPTION_KEY and the CLOUDINARY_* credentials; keep COOKIE_SECURE=false
npm run seed -- --email you@example.com --name "You"
npm run dev         # API http://localhost:4000, worker, polling bot, UI http://localhost:5173 (proxies /api)
```

Without `TELEGRAM_BOT_TOKEN` the polling process exits with a clear message while the API, worker and UI keep running. To debug one process alone: `cd server && npx tsx watch src/worker/index.ts` (or `src/api/index.ts`, `src/telegram/index.ts`).

### Production build without Docker

```bash
npm ci
npm run build --workspace=server     # server/dist/{api,worker,telegram}
npm run build                        # client/dist: deploy to any static host / CDN
NODE_ENV=production npm start        # API + worker
```

Or deploy the processes independently (and scale workers horizontally; concurrency comes from Generation advanced settings), from `server/`: `node dist/api/index.js`, `node dist/worker/index.js`. Serve `client/dist` from the same origin as the API (route `/api/*` to the API, everything else to `index.html`; the container renders `client/nginx/default.conf.template` at startup), behind HTTPS with `TRUST_PROXY=true`.

### Install or upgrade the PIXEL concept library

The 33 presets cover shopfronts, illuminated signs, dimensional lettering, window branding, Alucobond, large-format printing, banners, commercial plaques and a general fallback. **Settings → Generation → Advanced generation settings → Concept Routing** controls the selection mode, limits, scoring and optional lettering review.

Back up MongoDB and deploy matching API, worker and web builds. Run migration and review its unclassified report. Run the seed commands separately to inspect drafts before publishing and enabling. Use `npm.cmd` in PowerShell to pass flags through unchanged.

```bash
npm run concepts:migrate --workspace=server -- --dry-run
npm run concepts:migrate --workspace=server -- --apply
npm run concepts:seed --workspace=server -- --dry-run
npm run concepts:seed --workspace=server -- --apply
npm run concepts:seed --workspace=server -- --apply --publish
npm run concepts:seed --workspace=server -- --apply --publish --enable
npm run concepts:evaluate --workspace=server -- --routing-only
```

For built Docker images, use `docker compose exec api node dist/api/migrate-concepts.js` or `docker compose exec api node dist/api/seed-concepts.js` with the same flags. Bulk enable requires automatic routing, a maximum of three proposals, and the PIXEL fallback. Seeding preserves administrator customizations and existing published versions. Re-run to resume an interrupted import. Preview generation runs separately.

With the commercial library enabled, classify any existing concepts you want available for automatic routing and opt them into automatic selection. Installations with only unclassified concepts retain their original behavior. For rollback, set **Settings → Generation → Advanced generation settings → Concept Routing → Legacy**. Drain pending routed jobs and disable or archive the PIXEL presets before deploying a previous worker. Keep the additive fields, concept IDs, versions, usage history and media. Use the backup if point-in-time recovery is necessary.

Set a conservative **estimated per-image price** in **Settings → API Keys & Models** before enabling a daily cost budget or applying preview generation. Quota reservations use it for scheduled image attempts. Usage events account for reported quantities separately.

```bash
npm run concepts:previews --workspace=server -- --dry-run
npm run concepts:previews --workspace=server -- --apply --category=commercial_plaque --limit=4 --max-budget-usd=5
```

Preview apply can spend money and requires a working image model and private Cloudinary storage. Raster outputs and conceptual technical previews require a professional check before production. Install Noto Sans and Noto Sans Arabic when deploying outside Docker.

### Backups & operations

- Back up MongoDB (`mongodump`, or volume snapshots); media lives in Cloudinary (enable its backup feature if you need point-in-time copies). Redis holds only queue coordination (AOF enabled) and can be rebuilt — the recovery loop re-enqueues work from MongoDB.
- Cloudinary plan limits apply (for example, 10 MB per image or raw file on the free plan). An upload Cloudinary rejects fails the job with a clear, retryable storage error; the result is never reported as stored.
- Changing `CREDENTIALS_ENCRYPTION_KEY` makes stored provider keys unreadable; re-enter them.
- Health checks use Nginx `/healthz`, API `/api/v1/ready` (writable MongoDB replica set and Redis), and worker `/healthz` on `WORKER_HEALTH_PORT`. API `/api/v1/health` also reports Cloudinary status.

### Troubleshooting

| Symptom | Check |
|---|---|
| Sessions stay "Finalizing" | Worker running? Settings → Generation → Advanced generation settings shows the worker heartbeat and queue counts. |
| "No analysis model is configured" | Settings → API Keys & Models: set all three roles and save. |
| Webhook validation fails | `PUBLIC_BASE_URL` must be public HTTPS; the secret must match; stop the polling process. |
| API readiness reports `mongo: false` | Confirm the configured URI reaches a writable replica set and the replica members are reachable. Compose initializes a single-node set. |
| Login works but every action returns 403 | The account is a `viewer`, or a proxy strips the `X-Requested-With` header. |
| API container cannot reach Mongo after using the dev override | The replica set was initiated with `localhost`. Use one setup per volume, or reset with `docker compose down -v` (deletes data). |
| Images arrive as files instead of photos | Expected for physical sizes (cm/mm/in) or images > 2560 px, so Telegram does not recompress them. |

## 9. Tests

```bash
npm test                 # server: 90 tests (node:test via tsx)
npm run test:client      # client: 2 tests
npm run test:all         # both
```

- **Unit**: dimension parsing/normalization/precedence/conflicts, unit conversion, state machines, prompt composition & priority, usage cost math, media sniffing, AI output validation, concept/version lifecycle, size planning and sharp post-processing (crop/pad/upscale/DPI), OpenAI adapter request shapes and error classification against a local fake API, the production provider factory (real providers only), credential encryption, password hashing, Telegram HTTP client against a local fake Bot API, the **Cloudinary adapter** (resource types by MIME type, deterministic public IDs, private `authenticated` uploads, metadata mapping with no stored URL, raw fallback, upload/download/delete failures, short-lived signed download URLs built with the real SDK, legacy-key resolution, cached health check) and configuration validation.
- **Integration** (full core pipeline with in-memory adapters + the test-only fake provider): Scenarios **A–F** from the brief (A also checks that Cloudinary metadata is persisted on images, thumbnails, inputs and reference keys), queue-outage recovery, bounded retries, concept disabled mid-batch, no active concepts, missing AI configuration, invalid analysis output, clarification flow, delivery retry/permanent failure, storage failure then success (delivered exactly once), storage permanently unavailable (job fails clearly, no image record, nothing delivered), admin test generation, re-run, and Telegram behaviours (five commands, limits, spoofed files, approval/blocking, `/status`, `/history` ownership, group chats).

## 10. Verification status

| Verified | How |
|---|---|
| Install, tests, lint, builds | `npm ci`; commercial integration tests and client tests; ESLint clean on both workspaces; client Vite build; server type-check + bundle; `npm run check:secrets`. |
| Runtime against real MongoDB and Redis | `npm run dev`: API, worker and polling process start as separate processes; health reports Mongo and Redis; admin seeded with `npm run seed`, login through the Vite proxy, Settings and generation diagnostics (BullMQ queue counts) respond. `npm start`: built API + worker run; killing one stops the other. |
| Docker | Both images build; the full Compose stack runs. nginx serves the UI with the former security headers, falls back to `index.html` for client routes, and proxies `/api` (including the webhook route); the worker reports healthy. |
| OpenAI adapter, Telegram client | Against local fake HTTP servers (not the real services). |

**Needs real credentials:** live Cloudinary uploads/downloads (the adapter is tested with a fake client; set `CLOUDINARY_*` and generate one image end to end before going live), and any **live** OpenAI or Telegram call. Recommended first run: `docker compose up -d --build`, create an admin, add a provider, use *Test connection* and a concept *Test generation*, and check `GET /api/v1/health` reports `storage: true`.

## 11. Known limitations

- Only OpenAI is implemented as a real provider (the adapter interface supports adding others).
- OpenAI does not report billed amounts; all costs are estimates from the pricing you configure (seeded defaults for a few models are marked "verify").
- An administrator-requested retry after an uncertain provider charge can incur another charge. Usage events flag the uncertainty.
- Telegram has no idempotent send: if a worker dies after Telegram accepted an image but before the delivery was recorded, that image can be sent twice. The window is small (one DB write).
- Text extraction covers plain-text documents; PDFs are read natively by the analysis model; other formats (DOCX, etc.) are rejected with a clear message.
- Upscaling is resampling, not AI super-resolution. No print-ready guarantee is made for physical sizes.
- Daily quotas reset at 00:00 UTC. Admin UI is light-mode only.
