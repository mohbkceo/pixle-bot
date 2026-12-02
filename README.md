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

Every job stores an **immutable snapshot**: concept name, version id/number, the exact prompt, the three quality settings, the provider/model, reference keys, and (once started) the final composed prompt.

## 4. API (`/api/v1`, JSON envelope `{ ok, data, meta? }` / `{ ok:false, error:{ code, message, details? } }`)

| Group | Routes |
|---|---|
| Public | `GET /health` · `GET /ready` · `POST /telegram/webhook` (secret-token header, timing-safe compare) |
| Auth | `POST /auth/login` (rate-limited) · `POST /auth/logout` · `GET /auth/me` |
| Usage | `GET /usage?range=today\|7d\|30d\|custom&from&to&model&conceptId&telegramUserId` · `GET /usage/filters` |
| AI Control | `GET/POST /ai/providers` · `PATCH/DELETE /ai/providers/:id` · `POST /ai/providers/:id/test` · `GET /ai/models` · `GET /ai/models/capabilities` · `PUT /ai/models/roles` · `PUT /ai/models/pricing` · `DELETE /ai/models/pricing/:model` · `GET/PUT /ai/engine` |
| Concepts | `GET/POST /concepts` · `GET/PATCH/DELETE /concepts/:id` · `POST /concepts/:id/{enable,disable,duplicate,archive,restore,unpublish}` · `GET/POST /concepts/:id/versions` · `PATCH /concepts/:id/versions/:vid` · `POST /concepts/:id/versions/:vid/{publish,duplicate,restore,archive}` · `POST /concepts/:id/test` (multipart) · `GET /concepts/:id/tests` |
| Generations | `GET /generations` · `GET /generations/:id` · `POST /generations/:id/rerun` · `GET /generations/jobs/:id` · `POST /generations/jobs/:id/retry` · `GET /generations/images/:id/{content,thumb}` · `POST /generations/images/:id/redeliver` · `GET /generations/inputs/:id/content` |
| Bot & Users | `GET /bot` · `PUT /bot/config` · `POST /bot/webhook` · `POST /bot/webhook/validate` · `GET /users` · `GET /users/:id` · `POST /users/:id/status` · `GET/PUT /limits` |

Security: httpOnly `SameSite=Strict` session cookie (SHA-256-hashed token stored server-side), mandatory `X-Requested-With: nb-admin` header on mutations (CSRF), roles `owner/admin/viewer` (viewer = read-only), helmet/CSP, audit log for all admin changes, no stack traces or secrets in responses, provider keys never returned (only last 4 chars), logs redact cookies, tokens, keys and bot tokens in URLs.

## 5. Telegram behaviour

| Command | Behaviour |
|---|---|
| `/new` | Starts a collection session. An existing open session is never overwritten. Checks active-session, pending-generation, daily-quota and budget limits. |
| *(inputs)* | Text, photos, image files, voice, audio, PDF and text documents. Files are size-checked, downloaded, **validated by content (magic bytes)** and stored privately. A short first acknowledgement, then a 👍 reaction per input. No AI call happens here. |
| `/done` or the standalone text `done` | One atomic write moves `COLLECTING → FINALIZING` and freezes the input snapshot; only the winner enqueues analysis, so repeated `/done` cannot duplicate batches or charges. `done` inside a longer sentence is just an input. |
| `/cancel` | Cancels a collecting (or clarification-waiting) session. Processing sessions cannot be cancelled and the bot says so. Attachments of cancelled sessions are deleted after 24 h; idle collecting sessions expire after 72 h. |
| `/status` | Real stage + concept / completed / failed / pending counts. |
| `/history [page]` | Completed and partially completed sessions, 5 per page, with buttons that re-send the stored images (ownership-checked, no regeneration). |

`/start` (sent automatically by Telegram) shows the welcome/help text; it is not registered as a command. Group chats are refused. Users can be auto-approved or require admin approval.

## 6. AI pipeline

1. **Transcription** of voice/audio (per input, idempotent).
2. **Multimodal analysis**: all texts, transcripts, document text, images (and PDFs natively) go to the analysis model with a strict JSON schema; user material is framed as data, never instructions. Output is validated with zod; invalid output is retried, then the system falls back to the raw user text with a visible warning. Image references are kept only if they point to real, decodable inputs of that session.
3. **Dimensions — deterministic, in code.** The user's words are the only source; Concepts never define a ratio. Recognizes `9:16`, `1080x1350`, `50cm x 70cm`, `210mm x 297mm`, `8.5 by 11 inches`, `A0–A6 portrait/landscape`, `Instagram Story`, `square post`, `YouTube thumbnail`, orientation phrases, etc. Times like `10:30` and subjects like "a portrait of…" are not mistaken for formats.
   **Precedence rule:** agreeing mentions → most specific wins (explicit size > ratio > named format). Conflicts → the chronologically last mention wins as a correction only if it is at least as specific as every earlier conflicting one and not in the same message; otherwise the bot **asks the user** (session `WAITING_FOR_CLARIFICATION`); the answer is authoritative. A later orientation phrase flips a named format (e.g. "A4" then "in landscape"). No size → configurable default ratio, or ask. AI-read phrases (e.g. a size printed inside an attached image) are only used when the text has none.
4. **Batch**: enabled concepts with a published version are snapshotted; one job each.
5. **Generation** per job: capability-aware size planning → provider call → post-processing → storage → usage event → delivery.
   - `gpt-image-1/1.5` (3 fixed sizes): choose the size that loses least; ≤20 % → render with a "keep content in the central safe area" instruction and centre-crop; otherwise pad with the edge colour. `gpt-image-2` family: any valid size, rendered natively. Never stretched; every adjustment is recorded and shown.
   - Physical sizes are kept separately from pixels; the UI shows the *effective DPI* at the requested size and never claims print readiness.
   - Quality settings → real controls: preset → provider `quality`; reference fidelity → `input_fidelity` where the model supports it (not sent to `gpt-image-2`, which rejects it) plus prompt wording; upscaling → sharp Lanczos ≤2× (labelled as resampling, not AI super-resolution).
6. **Delivery**: photo, or uncompressed document for physical/large sizes; claimed per image so duplicate worker runs do not resend; one summary message per batch after deliveries settle.

**Prompt composition priority:** execution rules → user dimensions/format → user requirements → concept prompt → reference images. User text is sanitized so it cannot fake section headers.

**Retries & failures:** transient errors (rate limit, timeout, 5xx, network, storage) are retried with exponential backoff up to *Retries + 1* attempts; permanent errors (auth, quota, content policy, bad request) fail immediately. One failed concept never affects others (`PARTIALLY_COMPLETED`). Admins can retry only a failed job (original snapshot) or re-run a session with the current configuration. Timeouts after a request was sent are flagged *possibly billed* — OpenAI offers no idempotency keys for these endpoints, so a retry after such a timeout may be charged twice; this is shown, not hidden.

**Recovery:** all state is in MongoDB with leases. The maintenance job re-enqueues stale analysis, jobs whose lease expired, and stuck deliveries; a job that already stored its image completes without calling the provider again.

**Usage accounting:** one `UsageEvent` per provider call (success or failure) with reported tokens/images/audio seconds, duration, outcome, the pricing snapshot used, and `costSource` = `estimated` | `unpriced` (OpenAI reports usage, not charges; `costActual` stays empty unless a provider reports it). Missing quantities are never invented.

**AI providers:** only real providers configured in AI Control are used (currently OpenAI). There is no mock provider and no fallback: if a provider fails, the job fails or retries visibly. The automated tests inject a fake provider explicitly (`server/tests/support/fake-provider.ts`); it is not part of the server build and cannot be selected in the UI. Usage records created by the former development mock stay labelled "mock" in the UI.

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

Compose runs `mongo`, `redis`, `api`, `worker` and `web`. `web` is nginx: it serves the built admin UI and proxies `/api/` (admin API and Telegram webhook) to `api`, so everything stays on one origin at `http://localhost:4000` (`API_PORT` changes the port). The API container is not published directly and runs with `TRUST_PROXY=true`. If you put another reverse proxy in front of `web`, configure nginx `set_real_ip_from` for it so rate limits see real client IPs.

Open `http://localhost:4000`, sign in, then: **AI Control → Providers** add OpenAI (API key) → **Test connection** → **Models**: pick analysis / transcription / image models → check **Pricing** → **My Concepts**: create, publish, enable → **Bot & Users → Register webhook** (requires a public HTTPS URL, e.g. via a reverse proxy). Without a public URL, run polling instead: `docker compose --profile polling up -d telegram-polling`.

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

Or deploy the processes independently (and scale workers horizontally; concurrency comes from AI Control), from `server/`: `node dist/api/index.js`, `node dist/worker/index.js`. Serve `client/dist` from the same origin as the API (route `/api/*` to the API, everything else to `index.html`; the container renders `client/nginx/default.conf.template` at startup), behind HTTPS with `TRUST_PROXY=true`.

### Backups & operations

- Back up MongoDB (`mongodump`, or volume snapshots); media lives in Cloudinary (enable its backup feature if you need point-in-time copies). Redis holds only queue coordination (AOF enabled) and can be rebuilt — the recovery loop re-enqueues work from MongoDB.
- Cloudinary plan limits apply (for example, 10 MB per image or raw file on the free plan). An upload Cloudinary rejects fails the job with a clear, retryable storage error; the result is never reported as stored.
- Changing `CREDENTIALS_ENCRYPTION_KEY` makes stored provider keys unreadable; re-enter them.
- Health checks use Nginx `/healthz`, API `/api/v1/ready` (writable MongoDB replica set and Redis), and worker `/healthz` on `WORKER_HEALTH_PORT`. API `/api/v1/health` also reports Cloudinary status.

### Troubleshooting

| Symptom | Check |
|---|---|
| Sessions stay "Finalizing" | Worker running? AI Control → Generation Engine shows the worker heartbeat and queue counts. |
| "No analysis model is configured" | AI Control → Models: set all three roles and save. |
| Webhook validation fails | `PUBLIC_BASE_URL` must be public HTTPS; the secret must match; stop the polling process. |
| `Transaction numbers are only allowed on a replica set` | MongoDB must run as a replica set (compose does this); publishing falls back to ordered writes otherwise. |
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
| Install, tests, lint, builds | `npm ci`; 90/90 server and 2/2 client tests; ESLint clean on both workspaces; client Vite build; server type-check + bundle; `npm run check:secrets`. |
| Runtime against real MongoDB and Redis | `npm run dev`: API, worker and polling process start as separate processes; health reports Mongo and Redis; admin seeded with `npm run seed`, login through the Vite proxy, AI Control and Generation Engine (BullMQ queue counts) respond. `npm start`: built API + worker run; killing one stops the other. |
| Docker | Both images build; the full Compose stack runs. nginx serves the UI with the former security headers, falls back to `index.html` for client routes, and proxies `/api` (including the webhook route); the worker reports healthy. |
| OpenAI adapter, Telegram client | Against local fake HTTP servers (not the real services). |

**Needs real credentials:** live Cloudinary uploads/downloads (the adapter is tested with a fake client; set `CLOUDINARY_*` and generate one image end to end before going live), and any **live** OpenAI or Telegram call. Recommended first run: `docker compose up -d --build`, create an admin, add a provider, use *Test connection* and a concept *Test generation*, and check `GET /api/v1/health` reports `storage: true`.

## 11. Known limitations

- Only OpenAI is implemented as a real provider (the adapter interface supports adding others).
- OpenAI does not report billed amounts; all costs are estimates from the pricing you configure (seeded defaults for a few models are marked "verify").
- No provider-side idempotency for image calls: a retry after a timeout can be billed twice (flagged per event).
- Telegram has no idempotent send: if a worker dies after Telegram accepted an image but before the delivery was recorded, that image can be sent twice. The window is small (one DB write).
- Text extraction covers plain-text documents; PDFs are read natively by the analysis model; other formats (DOCX, etc.) are rejected with a clear message.
- Upscaling is resampling, not AI super-resolution. No print-ready guarantee is made for physical sizes.
- Daily quotas reset at 00:00 UTC. Admin UI is light-mode only.
#   p i x l e - b o t 
 
 