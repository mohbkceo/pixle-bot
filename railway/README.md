# Deploy PIXEL on Railway

The public client serves the built admin site and forwards `/api` to the private API. Telegram calls the same public origin. The API and BullMQ worker use the same server image and separate start commands. Keep the client, server, worker and any Railway data services in the same Railway environment.

## Service settings

Connect all three services to the same GitHub repository and branch. Keep **Root Directory** at `/` for each service so Docker can access the workspace lockfile, both manifests and the shared types.

| Railway service | Root directory | Config file path | Dockerfile | Start command | Port | Health check | Networking |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `client` | `/` | `/railway/client.toml` | `client/Dockerfile` | Clear the custom command. Use the image default `nginx -g 'daemon off;'` via the official entrypoint. | `5173` | `/healthz` | Attach `pixle.tamqo.com` with target port `5173`. |
| `server` | `/` | `/railway/server.toml` | `server/Dockerfile` | `node dist/api/index.js` | `4000` | `/api/v1/ready` | Private only |
| `worker` | `/` | `/railway/worker.toml` | `server/Dockerfile` | `node dist/worker/index.js` | `4001` | `/healthz` | Private only |

The config files specify the Dockerfile, health check path and 300-second timeout. Set **Config File Path** separately for each service. Remove any stale `RAILWAY_DOCKERFILE_PATH` override, or set it to the corresponding Dockerfile in the table if configuring the service through the dashboard instead. Clear any Vite start command on the client. The Nginx entrypoint must run to render its template. Set the worker to one replica initially with Serverless disabled so it can consume queues and run recovery continuously. See [Railway Dockerfile paths](https://docs.railway.com/builds/dockerfiles), [start commands](https://docs.railway.com/deployments/start-command), and [health checks](https://docs.railway.com/deployments/healthchecks).

## Variables

Set these runtime variables on **client**:

```dotenv
PORT=5173
API_UPSTREAM=http://server.railway.internal:4000
TRUST_RAILWAY_PROXY=true
```

The client uses Railway’s injected HTTPS scheme and client address when this setting is enabled. Keep the setting off for plain HTTP Compose. The private origin is used by Nginx at runtime. Browser requests use same-origin `/api`. See [Railway private networking](https://docs.railway.com/networking/private-networking) and [edge request headers](https://docs.railway.com/networking/public-networking/specs-and-limits).

Set these on **server**:

```dotenv
NODE_ENV=production
PORT=4000
PUBLIC_BASE_URL=https://pixle.tamqo.com
TRUST_PROXY=true
COOKIE_SECURE=true
```

Set these on **worker**:

```dotenv
NODE_ENV=production
PORT=4001
WORKER_HEALTH_PORT=4001
RAILWAY_DEPLOYMENT_DRAINING_SECONDS=300
```

Railway uses `PORT` to probe each service. The worker’s HTTP listener uses `WORKER_HEALTH_PORT`, so keep the two worker values equal. The API and worker listen on both IPv4 and IPv6.

Add the following secrets to **server** and **worker**. You can reference the server’s value from the worker, for example `${{server.MONGODB_URI}}`.

| Variable | Value |
| --- | --- |
| `MONGODB_URI` | Private URI for the existing writable MongoDB replica set. Use the same database as the current deployment. |
| `REDIS_URL` | Private Redis URI, for example `${{Redis.REDIS_URL}}` if the Redis service is named `Redis`. |
| `CREDENTIALS_ENCRYPTION_KEY` | The existing base64-encoded 32-byte key. Keep the same value on both services so the worker can decrypt provider settings. |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Existing Cloudinary environment and API credentials as bootstrap fallbacks. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` | Existing Telegram credentials as bootstrap fallbacks. Keep them during the initial rollout. |

Reuse the existing MongoDB and Redis deployments if they meet those requirements. For Railway MongoDB HA, use the HAProxy service’s private `MONGO_URL` with its supplied `directConnection=true` option and the existing PIXEL database name. With MongoDB Atlas, use the provided replica-set connection string and the required network access. A standalone MongoDB can respond to pings but does not pass the production readiness check. Use persistent Redis with `maxmemory-policy=noeviction` for BullMQ. Both Redis client paths support IPv4 and IPv6. See [Railway MongoDB HA connection strings](https://docs.railway.com/databases/mongo-ha), [Railway Redis](https://docs.railway.com/databases/redis), and [Railway IPv6 library settings](https://docs.railway.com/networking/private-networking/library-configuration).

## Rollout and verification

1. Configure and release the private API and the worker, then release the client and confirm its domain target port. Check the three per-service health probes in Railway. API readiness includes writable MongoDB and a Redis PING. Worker readiness additionally requires active BullMQ consumers. The client probe checks only Nginx so a temporary upstream outage does not block serving the app.
2. Confirm both public paths respond with HTTP 200:

   ```sh
   curl -fsS https://pixle.tamqo.com/healthz
   curl -fsS https://pixle.tamqo.com/api/v1/ready
   ```

3. Sign in over HTTPS. The session uses a Secure, HttpOnly, SameSite cookie for the public origin. If the database is brand new, create the first admin from a shell in the server service with `node dist/api/create-admin.js --email your-admin@example.com --name "Your Name"`. Existing databases keep their administrators and sessions.
4. In **Settings → General → Connection diagnostics**, confirm the expected webhook is `https://pixle.tamqo.com/api/v1/telegram/webhook`. If that URL changed, register it from the admin UI using the current Telegram credentials. Use webhook mode on Railway. The optional Telegram polling process is for local development.
5. Check the worker heartbeat and queues in **Settings → Generation → Advanced generation settings**. The public `/api/v1/health` endpoint also checks Cloudinary. Railway probes gate deployment activation and run during rollout. See [Railway health checks](https://docs.railway.com/deployments/healthchecks).

For local Docker Compose the browser port remains `API_PORT` (default `4000`). Nginx listens on container port `80` and proxies to `http://api:4000`. For a rollback, use the previous compatible API and worker deployments and keep the client’s domain target port synchronized with the container listener.

Deploy the new API and worker together before activating dashboard-managed credentials. Both services need the same MongoDB database and encryption key. Telegram and Cloudinary credentials apply on the next operation without a restart. See the [settings migration and rollback procedure](../README.md#settings-rollout-migration-and-rollback).
