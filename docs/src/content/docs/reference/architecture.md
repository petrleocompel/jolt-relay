---
title: Architecture
description: How Jolt Relay is put together, from an HTTP request down to Postgres, APNs and FCM.
---

Jolt Relay is one TypeScript application that serves both the JSON API and
the operator's admin UI, backed by Postgres.

| Concern         | Built with                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------ |
| API and admin UI | [TanStack Start](https://tanstack.com/start): server route handlers and server-rendered React routes |
| Server runtime  | Nitro, via its Vite plugin; the build output is `.output/server/index.mjs`                 |
| Database        | Postgres 16 through Drizzle ORM (`postgres` driver); migrations by drizzle-kit             |
| Admin sign-in   | Better Auth, email and password. Only operators sign in; servers and devices never do.     |
| Server JWTs     | `jose`, EdDSA over the server's Ed25519 key                                                |
| Validation      | Zod, mirroring the OpenAPI contract                                                        |
| Push            | APNs over HTTP/2 with token-based (`.p8`) auth; FCM HTTP v1 with a service account          |
| Admin UI        | React 19, Tailwind CSS 4, shadcn/ui components, Recharts                                   |
| Error reporting | Sentry, when `SENTRY_DSN` is set                                                           |

## Source layout

```text
src/
  server.ts              server entry
  env.ts                 environment variables, validated with Zod at startup
  routes/                file-based routes (TanStack Router)
    v1/servers.ts        POST /v1/servers
    v1/send.ts           POST /v1/send
    v1/challenge.ts      GET /v1/challenge
    v1/devices.index.ts  POST /v1/devices
    v1/devices.$relayToken.ts  DELETE /v1/devices/{relayToken}
    admin.*.tsx          the admin UI
    api/auth/$.tsx       Better Auth's endpoints at /api/auth/*
    healthz.ts           GET /healthz
    openapi[.]yaml.ts    GET /openapi.yaml
  api/                   HTTP layer: error shape, body parsing and size caps, Zod schemas
  protocol/              spec primitives: ids.ts (serverId, relayToken), envelope.ts, jwt.ts
  providers/             push providers: types.ts, apns.ts, fcm.ts, console.ts
  attestation/           App Attest and Play Integrity verification
  services/              business logic: send, limits, settings, devices, servers, challenges, stats
  server/                server functions the admin UI calls (createServerFn)
  auth/                  Better Auth configuration and trusted origins
  db/                    Drizzle schema and connection
  cron/                  retention, roll-up and cleanup jobs
scripts/                 seed-admin, cron runner, OpenAPI drift check, smoke test
drizzle/                 SQL migrations
openapi/relay-v1.yaml    the API contract
spec/                    protocol v1 and its test vectors
```

## The path of a send

Take `POST /v1/send`:

1. **Route.** `src/routes/v1/send.ts` matches the path. Every API handler is
   wrapped in `handler()` from `src/api/http.ts`, which turns a thrown
   `RelayError` into the `{ "error": …, "message": … }` body with its status,
   and a Zod validation error into `422 invalid_request`.
2. **Authentication.** `requireServer()` in `src/services/servers.ts` reads the
   claimed `serverId` from the JWT, loads that server's public key, and
   verifies the token with `src/protocol/jwt.ts`. A blocked server is refused
   only after its signature checked out.
3. **Body.** `parseBody()` caps the body at 1 MiB and parses it. At this stage
   each message only has to name a `relayToken`; more than 100 messages is
   `413 too_many_messages`.
4. **Batch.** `sendBatch()` in `src/services/send.ts` looks up all
   registrations by `relayToken` hash in one query, then handles each message
   on its own, in this order:
   1. shape: kind, TTL, collapse ID and envelope (`checkEnvelope()` in
      `src/protocol/envelope.ts`), else `rejected`;
   2. registration: unknown, revoked, retired, or another server's are all
      `unregistered`, and none of them touches anybody's quota;
   3. limits: the in-memory burst buckets, then the daily quotas in Postgres
      (`src/services/limits.ts`), else `rate_limited`;
   4. provider: the provider's answer is the status.
5. **Bookkeeping.** Devices the provider reported gone are retired along with
   all their registrations, successful registrations get a coarse
   `lastSentAt`, and the hour's counts per kind, provider and outcome are
   added to `send_stats_hourly`. Distinct provider failures are logged once
   per batch with a count.
6. **Response.** One status per message, in request order.

`sendBatch()` takes its store, providers and burst limiter as parameters, so
the tests run the whole flow against fakes.

## Providers

`src/providers/types.ts` defines the `PushProvider` interface. A provider never
throws for a single message: a dead token or a `5xx` is a result.

- `ApnsProvider` (`apns.ts`) keeps one HTTP/2 session per APNs gateway,
  signs its provider JWT with the `.p8` key, and sends the alert and silent
  pair. One key serves both the sandbox and production gateways; the device's
  registered environment picks one.
- `FcmProvider` (`fcm.ts`) posts one data message to the FCM HTTP v1 API with
  an OAuth access token minted from the service account.
- `ConsoleProvider` (`console.ts`) logs what it would have sent, with the
  token's last characters and the envelope's size only, and reports success.

`src/providers/index.ts` decides which providers exist. APNs is real with
credentials, the console provider without them outside production, and absent
in production. FCM is real with a service account and absent without one. A
device registering for an absent provider gets `503 provider_unavailable`.

## Attestation

`src/attestation/index.ts` turns a registration's attestation into one
recorded outcome according to `ATTESTATION_MODE`; see
[Attestation](/jolt-relay/operations/attestation/).

- `app-attest.ts` verifies Apple App Attest attestation objects and
  assertions. It parses CBOR (`cbor.ts`) and the DER it needs (`der.ts`) with
  small parsers of its own instead of a dependency, and checks the
  certificate chain against the Apple App Attestation Root CA pinned in
  `apple-root.ts`.
- `play-integrity.ts` asks Google to decode an integrity token and judges the
  verdict.

Challenges (`src/services/challenge.ts`) are stateless: 32 bytes made of an
expiry, 12 random bytes and a truncated HMAC, keyed from `BETTER_AUTH_SECRET`.
`GET /v1/challenge` writes nothing. Spending one inserts it into
`used_challenge`, which is what makes it single-use.

## Settings

Relay-wide settings (`src/services/settings.ts`) resolve in a fixed order:
the environment variable if set, otherwise the value an admin chose at
`/admin/settings`, otherwise the default. An environment variable locks the
value in the admin UI. Settings are read from the database on each use, not
cached, so a change reaches every instance at once. There are three: the two
global daily limits and whether new servers may register.

## The admin UI

The admin pages are server-rendered React routes in `src/routes/admin.*.tsx`.
They call server functions in `src/server/admin.ts`, which check for an admin
session, read the stats and settings services, and write every change to the
audit log. They never call the public API. See
[Admin UI](/jolt-relay/operations/admin/).

## Database

`src/db/schema.ts` defines the tables:

| Table                                        | Holds                                                                         |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| `user`, `session`, `account`, `verification` | Better Auth's tables, for operators only. `user` adds `role`.                 |
| `server`                                     | One row per server key: public key, opt-in name and URL, version, status, block reason, limit overrides, operator note |
| `device`                                     | One row per provider token: platform, environment, `appId`, attestation outcome |
| `app_attest_key`                             | App Attest keys that checked out, with their public key and signature counter |
| `registration`                               | One row per (device, server), keyed by the SHA-256 of its `relayToken`        |
| `used_challenge`                             | Spent attestation challenges, until they would have expired                   |
| `usage_daily`                                | Daily counters for the per-server and per-registration limits                 |
| `send_stats_hourly`                          | Message counts per server, hour, kind, provider and outcome                   |
| `send_stats_daily`                           | The same counts rolled up per UTC day                                         |
| `relay_setting`                              | Admin-changed relay settings                                                  |
| `admin_audit_log`                            | Every change an admin made                                                    |

There is deliberately no table with a row per message, and no column that
could hold an envelope.

Migrations are SQL files in `drizzle/`, generated with `pnpm db:generate` and
applied with `pnpm db:migrate`. In the compose stack, the `migrate` service
applies them before `app` starts.

## Cron jobs

The `cron` service runs `pnpm cron` once an hour, which runs every job in
`src/cron/` once. See [Cron jobs](/jolt-relay/operations/cron/).
