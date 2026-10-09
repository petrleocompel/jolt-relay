---
title: Deploy
description: Run Jolt Relay from the published image with one compose file, or build it from source and run it behind Caddy or your own reverse proxy.
---

Most people never need to run a relay: a self-hosted
[Jolt Server](https://petrleocompel.github.io/jolt-server/) uses the official
one. You need your own relay only if you operate it, or if you ship your own
build of the apps; see [Running a relay for a fork](/jolt-relay/self-hosting/forks/).

You need a Linux machine with Docker and the Compose plugin, a domain that
points at it, and ports 80 and 443 reachable from the internet. Phones and
servers reach the relay over HTTPS only.

## Run the published image

The `compose.yaml` at the root of the repository runs the published image
`ghcr.io/petrleocompel/jolt-relay` and needs no checkout of the source.

1. **Download the compose file and the example configuration.**

   ```bash
   mkdir jolt-relay && cd jolt-relay
   curl -fsSLO https://raw.githubusercontent.com/petrleocompel/jolt-relay/main/compose.yaml
   curl -fsSL -o .env https://raw.githubusercontent.com/petrleocompel/jolt-relay/main/.env.example
   ```

   Compose reads `.env` from the same directory as `compose.yaml`, so keep the
   two together.

2. **Edit `.env`.**

   | Variable             | What to put there                                                                                      |
   | -------------------- | ------------------------------------------------------------------------------------------------------ |
   | `APP_HOST`           | The relay's domain, for example `relay.example`. No scheme.                                            |
   | `BETTER_AUTH_SECRET` | Generate with `openssl rand -base64 48`. At least 32 characters. It also keys attestation challenges.  |
   | `POSTGRES_PASSWORD`  | Anything long. The database is only reachable inside the compose network.                              |
   | `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8` | Your APNs key. See [APNs](/jolt-relay/operations/apns/).                       |
   | `ALLOWED_APP_IDS`    | The bundle IDs and Android packages this relay serves.                                                 |

   The containers run with `NODE_ENV=production`, whatever `.env` says. In
   production, a relay without APNs credentials refuses iOS registrations
   instead of pretending to deliver them. Add
   [FCM](/jolt-relay/operations/fcm/) credentials if you serve Android. The
   [configuration reference](/jolt-relay/operations/configuration/) lists every
   variable.

   To pin a release instead of following `latest`, set `RELAY_VERSION` to an
   image tag.

3. **Start it.**

   ```bash
   docker compose up -d
   ```

   This starts:

   - `db`: Postgres 16 (`postgres:16-alpine`), with its data in a named volume.
   - `migrate`: runs the database migrations to completion, then exits. If it
     fails, nothing else starts.
   - `app`: the API and the admin UI on port 3000 inside the network.
   - `cron`: the retention and roll-up jobs, once an hour. See
     [Cron jobs](/jolt-relay/operations/cron/).
   - `caddy`: listens on ports 80 and 443 and gets a Let's Encrypt
     certificate for `APP_HOST`.

4. **Check it.**

   ```bash
   curl https://relay.example/healthz
   ```

   A healthy relay answers `{"status":"ok","db":"up"}`. If the database is
   unreachable it answers `503` with `{"status":"degraded","db":"down"}`.
   Without APNs credentials, the `app` logs a warning that iOS registrations
   are refused.

5. **Create the first admin.**

   ```bash
   docker compose exec -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='at-least-12-chars' app pnpm db:seed-admin
   ```

   The seed script reads only its own process environment, so pass the values
   with `-e`. The password must be at least 12 characters. The admin UI is at
   `https://relay.example/admin`. There is no public sign-up. See
   [Admin UI](/jolt-relay/operations/admin/).

Then point jolt-servers at the relay. A jolt-server only sends through a relay
if the app trusts it: the apps register only with relays on their built-in
allow-list. For the official apps that is the official relay; for your own
builds, see [Running a relay for a fork](/jolt-relay/self-hosting/forks/).

## Build from source

To run your own build, use the compose files in `deploy/`. They build the
image from the repository's `Dockerfile`.

| File                                 | What it does                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `deploy/docker-compose.yml`          | Base stack: `db`, `migrate`, `app`, `cron`. Publishes nothing.                     |
| `deploy/docker-compose.selfhost.yml` | Adds Caddy on ports 80 and 443, for TLS with Let's Encrypt.                        |
| `deploy/docker-compose.dev.yml`      | Publishes Postgres on `127.0.0.1:${POSTGRES_HOST_PORT:-5432}` for local development. |

```bash
git clone https://github.com/petrleocompel/jolt-relay
cd jolt-relay
cp .env.example .env
# edit .env as above, and delete the DATABASE_URL line
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.selfhost.yml up -d --build
```

- **Pass `--env-file .env`.** With `-f deploy/…`, Compose looks for `.env` in
  `deploy/`, not in the repository root.
- **Remove `DATABASE_URL` from `.env`.** The one in `.env.example` points at
  `127.0.0.1`, which is right for `pnpm dev` on your machine but inside a
  container is the container itself.
- Set `RELAY_IMAGE` to run an image from a registry instead of building one.

Create the first admin the same way:

```bash
docker compose --env-file .env -f deploy/docker-compose.yml exec \
  -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='at-least-12-chars' app pnpm db:seed-admin
```

### Behind your own reverse proxy

Leave out `docker-compose.selfhost.yml`. The base file does not publish the
app, so add an overlay that does, and name it explicitly:

```yaml
# deploy/docker-compose.override.yml
services:
  app:
    ports:
      - "127.0.0.1:7386:3000"
```

```bash
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.override.yml up -d --build
```

Then point your proxy at `127.0.0.1:7386`. The proxy must:

- terminate TLS for the relay's domain;
- pass the `Authorization` header through unchanged, since servers
  authenticate with it;
- allow request bodies of at least 1 MiB, the size of a full
  `POST /v1/send`;
- append the client's address to `X-Forwarded-For`, and be the only way to
  reach the app's port. The relay counts its per-address limits on the entry
  your proxy appended; see
  [`TRUST_PROXY_HOPS`](/jolt-relay/operations/configuration/#trust_proxy_hops).

The relay's URL may include a path prefix, such as
`https://relay.example/jolt/`. Servers and apps make sure it ends in `/` and
resolve `v1/…` against it (protocol C1), so the proxy has to strip the prefix
before forwarding. The admin UI expects to be served from the root, so give
it its own origin if you prefix the API.

If the admin UI is reached on an origin other than `https://$APP_HOST`, set
`PUBLIC_URL` (or `BETTER_AUTH_URL` outside Compose) to that origin, or admin
sign-in fails. See [Configuration](/jolt-relay/operations/configuration/#public_url).

## Upgrading

```bash
docker compose pull
docker compose up -d
```

`migrate` brings the schema up to date before the new `app` starts. Back up
the database first; see [Backup & restore](/jolt-relay/operations/backup-restore/).
