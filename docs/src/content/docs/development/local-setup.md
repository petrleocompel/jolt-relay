---
title: Local setup
description: Run Jolt Relay on your own machine against a Postgres in Docker, without any Apple or Google credentials.
---

You can run the whole relay locally without Apple or Google accounts. Without
APNs credentials, and outside production, the relay uses its console
provider: it accepts iOS registrations and logs each push it would have sent.

## Requirements

- Node.js 22.
- pnpm, through Corepack. The repository pins the pnpm version in
  `package.json`:

  ```bash
  corepack enable
  ```

- Docker with the Compose plugin, for Postgres.

## Steps

1. **Clone and configure.**

   ```bash
   git clone https://github.com/petrleocompel/jolt-relay
   cd jolt-relay
   cp .env.example .env
   ```

   Set `BETTER_AUTH_SECRET` in `.env` (`openssl rand -base64 48`). The other
   defaults suit local development: `NODE_ENV=development`, a `DATABASE_URL`
   pointing at `127.0.0.1:5432`, and empty `APNS_*` values.

2. **Start Postgres.**

   ```bash
   docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml up -d db
   ```

   The development overlay publishes Postgres on
   `127.0.0.1:${POSTGRES_HOST_PORT:-5432}`. If port 5432 is taken, set
   `POSTGRES_HOST_PORT` and change the port in `DATABASE_URL` to match.

3. **Install, migrate and create an admin.**

   ```bash
   pnpm install
   pnpm db:migrate
   pnpm db:seed-admin
   ```

   `pnpm db:seed-admin` reads `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 12
   characters) and `ADMIN_NAME` from `.env`.

4. **Run the relay.**

   ```bash
   pnpm dev
   ```

   The relay listens on `http://127.0.0.1:3000`. The admin UI is at
   `http://127.0.0.1:3000/admin`, the contract at
   `http://127.0.0.1:3000/openapi.yaml`.

## Walk the API

With the relay running, the smoke test plays both a jolt-server and an app
against it:

```bash
pnpm smoke
```

It registers a throwaway server with a fresh Ed25519 key, registers a made-up
iOS device for it, sends it an encrypted test message, checks that a second
server cannot reach that registration, then revokes the registration and
checks it is gone. Each push shows up in the relay's log as a console
provider line such as:

```text
[push:apns] test from srv_… -> cz.peelco.jolt (sandbox) token …a1b2c3, envelope 180 B, ttl 3600s
```

The smoke test reads `RELAY_URL` (default `http://localhost:3000`) and
`SMOKE_APP_ID` (default `cz.peelco.jolt`), so it can also check a deployed
relay. Against a production relay it needs real APNs credentials there, and it
leaves one server behind; the device it registered is removed by the cron
jobs a week later.

## Android locally

There is no console provider for FCM. Without `FCM_SERVICE_ACCOUNT`, Android
registrations get `503 provider_unavailable`, also in development. To try FCM
locally, set `FCM_SERVICE_ACCOUNT` to a service account of a test Firebase
project; see [FCM](/jolt-relay/operations/fcm/).

## Useful commands

| Command                  | What it does                                                    |
| ------------------------ | --------------------------------------------------------------- |
| `pnpm dev`               | Run the relay with hot reload on port 3000                      |
| `pnpm build`, `pnpm start` | Build and run the production server (`.output/server/index.mjs`) |
| `pnpm db:generate`       | Generate a migration in `drizzle/` from `src/db/schema.ts`      |
| `pnpm db:migrate`        | Apply migrations                                                |
| `pnpm db:studio`         | Open Drizzle Studio on the database                             |
| `pnpm db:seed-admin`     | Create or promote an admin                                      |
| `pnpm cron`              | Run every [cron job](/jolt-relay/operations/cron/) once         |
| `pnpm smoke`             | Walk the API against a running relay                            |

See [Testing](/jolt-relay/development/testing/) for the checks to run before
a pull request.
