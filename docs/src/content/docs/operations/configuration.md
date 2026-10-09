---
title: Configuration reference
description: Every environment variable Jolt Relay and its compose files read, with defaults and what each one changes.
---

Jolt Relay is configured with environment variables. With the root
`compose.yaml` you set them in a `.env` file next to it. The relay validates
its own variables (`src/env.ts`) when it starts. A value that fails
validation, such as a `BETTER_AUTH_SECRET` shorter than 32 characters, an
`ATTESTATION_MODE` other than `off`, `log` or `enforce`, or a limit that is
not a positive whole number, stops the relay instead of being guessed at.

Start from [`.env.example`](https://github.com/petrleocompel/jolt-relay/blob/main/.env.example).
Never commit `.env`, an APNs `.p8` key or a Google service account key.

For the optional variables, an empty value (`VAR=`) means the same as not
setting it at all.

## Summary

| Variable                                                                         | Required             | Default                 |
| -------------------------------------------------------------------------------- | -------------------- | ----------------------- |
| [`APP_HOST`](#app_host)                                                          | Yes, for Compose     | none                    |
| [`PUBLIC_URL`](#public_url)                                                      | No                   | `https://$APP_HOST`     |
| [`BETTER_AUTH_SECRET`](#better_auth_secret)                                      | Yes                  | none                    |
| [`BETTER_AUTH_URL`](#better_auth_url)                                            | No                   | `http://127.0.0.1:3000` |
| [`TRUSTED_ORIGINS`](#trusted_origins)                                            | No                   | empty                   |
| [`POSTGRES_USER`, `POSTGRES_DB`](#postgres_user-postgres_db)                     | No                   | `relay`                 |
| [`POSTGRES_PASSWORD`](#postgres_password)                                        | Yes, for Compose     | none                    |
| [`DATABASE_URL`](#database_url)                                                  | Yes, outside Compose | none                    |
| [`POSTGRES_HOST_PORT`](#postgres_host_port)                                      | No                   | `5432`                  |
| [`NODE_ENV`](#node_env)                                                          | No                   | `development`           |
| [`ALLOWED_APP_IDS`](#allowed_app_ids)                                            | No                   | `cz.peelco.jolt`        |
| [`APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8`](#apns_key_id-apns_team_id-apns_key_p8) | For iOS          | empty                   |
| [`FCM_SERVICE_ACCOUNT`](#fcm_service_account)                                    | For Android          | empty                   |
| [`FCM_PROJECT_ID`](#fcm_project_id)                                              | No                   | from the service account |
| [`ATTESTATION_MODE`](#attestation_mode)                                          | No                   | `log`                   |
| [`APP_ATTEST_TEAM_ID`](#app_attest_team_id)                                      | No                   | `APNS_TEAM_ID`          |
| [`PLAY_INTEGRITY_SERVICE_ACCOUNT`](#play_integrity_service_account)              | No                   | `FCM_SERVICE_ACCOUNT`   |
| [`PLAY_INTEGRITY_CERT_SHA256`](#play_integrity_cert_sha256)                      | No                   | empty (any)             |
| [`LIMIT_PER_REGISTRATION_PER_DAY`](#limit_per_registration_per_day-limit_per_server_per_day) | No       | admin setting, `500`    |
| [`LIMIT_PER_SERVER_PER_DAY`](#limit_per_registration_per_day-limit_per_server_per_day) | No             | admin setting, `20000`  |
| [`SERVER_REGISTRATION_OPEN`](#server_registration_open)                          | No                   | admin setting, open     |
| [`BURST_*`](#burst-smoothing)                                                    | No                   | see entry               |
| [`TRUST_PROXY_HOPS`](#trust_proxy_hops)                                          | No                   | `0`; `1` in the compose files |
| [`RATE_LIMIT_*`](#per-address-limits)                                            | No                   | see entry               |
| [`DEAD_REGISTRATION_RETENTION_DAYS`](#dead_registration_retention_days)          | No                   | `7`                     |
| [`STATS_HOURLY_RETENTION_DAYS`](#stats_hourly_retention_days-stats_daily_retention_days) | No           | `90`                    |
| [`STATS_DAILY_RETENTION_DAYS`](#stats_hourly_retention_days-stats_daily_retention_days) | No            | `730`                   |
| [`AUDIT_LOG_RETENTION_DAYS`](#audit_log_retention_days)                          | No                   | `365`                   |
| [`SENTRY_DSN`](#sentry_dsn)                                                      | No                   | empty                   |
| [`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`](#admin_email-admin_password-admin_name) | For seeding only | none, none, `Admin` |
| [`RELAY_VERSION`](#relay_version)                                                | No                   | `latest`                |
| [`RELAY_IMAGE`](#relay_image)                                                    | No                   | built locally           |

## Settings an environment variable locks

Three settings can be changed by an admin at `/admin/settings` while the relay
runs:

- the daily limit per registration;
- the daily limit per server;
- whether new servers may register.

Each also has an environment variable. When the variable is set, it wins
outright, and the admin page shows the value as locked by that variable. When
it is unset, the admin's choice applies, and without one, the default. This
lets an operator pin a value in their compose file without it being changed
quietly from a web page.

## Public address

### `APP_HOST`

The public domain the relay is reached on, without a scheme, for example
`relay.example`. Required by `compose.yaml`. Used as the Caddy site address,
so Caddy requests a certificate for it, and to build the default public URL,
`https://$APP_HOST`.

```dotenv
APP_HOST=relay.example
```

### `PUBLIC_URL`

Optional. The full public origin, including the scheme and any port. It
overrides `https://$APP_HOST` as `BETTER_AUTH_URL` in the containers. Set it
when you terminate TLS elsewhere or reach the admin UI on another address.

## Admin authentication

### `BETTER_AUTH_SECRET`

**Required.** At least 32 characters. Generate one with:

```bash
openssl rand -base64 48
```

It is the secret for admin sessions, and the relay also derives the key for
attestation challenges from it. Changing it logs every admin out and
invalidates any challenge issued in the last five minutes; a device whose
registration fails because of that simply registers again.

### `BETTER_AUTH_URL`

The relay's own public origin, as Better Auth sees it. Default
`http://127.0.0.1:3000`, which suits `pnpm dev`. Compose sets it from
`PUBLIC_URL`, or `https://$APP_HOST`. It has to match the origin you open the
admin UI on, or sign-in fails.

### `TRUSTED_ORIGINS`

Optional. Extra origins the admin UI may be signed in from, comma-separated.
Use it when the relay answers to more than one name. When `NODE_ENV` is not
`production`, the loopback aliases of `BETTER_AUTH_URL` (`localhost`,
`127.0.0.1`, `[::1]` on the same port) are trusted automatically.

## Database

### `POSTGRES_USER`, `POSTGRES_DB`

The Postgres user and database name, both `relay` in `.env.example`. Used to
initialise the `db` container and to build the database URL the other
containers use.

### `POSTGRES_PASSWORD`

**Required** by `compose.yaml`. `.env.example` ships with `relay`; change it
for anything internet-facing.

### `DATABASE_URL`

The Postgres connection string. Required by the relay itself, but you only set
it by hand outside the containers, for example for `pnpm dev`:

```dotenv
DATABASE_URL=postgres://relay:relay@127.0.0.1:5432/relay
```

The containers build their own from the `POSTGRES_*` values. Remove it from a
`.env` you use with the files in `deploy/`; see
[Deploy](/jolt-relay/operations/deploy/#build-from-source).

### `POSTGRES_HOST_PORT`

Only used by `deploy/docker-compose.dev.yml`, which publishes Postgres on
`127.0.0.1:$POSTGRES_HOST_PORT`. Default `5432`.

## Runtime

### `NODE_ENV`

`development`, `test` or `production`. Default `development`. It decides:

- what happens without APNs credentials: the console provider outside
  production, refused iOS registrations in production;
- whether loopback aliases are trusted for admin sign-in (not in
  `production`);
- the Sentry environment name and trace sample rate (10% in `production`, all
  traces otherwise).

### `PORT`

The port the relay listens on inside the container, `3000`. Set by the
compose files.

## Apps and providers

### `ALLOWED_APP_IDS`

Bundle IDs and Android packages that devices may register for,
comma-separated. Default `cz.peelco.jolt`. A registration for any other
`appId` gets `403 app_not_allowed`. For APNs the `appId` is also the
`apns-topic`, so every iOS bundle ID listed here must belong to the Apple team
of your APNs key.

```dotenv
ALLOWED_APP_IDS=com.example.jolt,com.example.jolt.android
```

### `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8`

Token-based APNs credentials: the key's ID, your Apple team ID, and the full
contents of the `.p8` file. **All three are needed.** One key serves both the
sandbox and the production gateway; each device says which one it needs.

Without all three, the relay uses the console provider outside production,
which logs what it would have sent. In production it refuses iOS
registrations with `503 provider_unavailable` instead of accepting tokens it
cannot deliver to.

`APNS_KEY_P8` holds the whole key. Write the line breaks as literal `\n` if
you need it on one line, for example in a CI variable. See
[APNs](/jolt-relay/operations/apns/).

```dotenv
APNS_KEY_ID=ABC123DEFG
APNS_TEAM_ID=XXXXXXXXXX
APNS_KEY_P8=-----BEGIN PRIVATE KEY-----\nMIG...\n-----END PRIVATE KEY-----
```

### `FCM_SERVICE_ACCOUNT`

A Firebase service account key for the FCM HTTP v1 API, as the JSON itself or
its base64. Optional. Without it, Android registrations get
`503 provider_unavailable`, in every environment. See
[FCM](/jolt-relay/operations/fcm/).

### `FCM_PROJECT_ID`

Optional. The Firebase project to send through. Defaults to the `project_id`
in the service account. Set it only if the service account lives in a
different Google Cloud project from the Firebase project.

## Attestation

See [Attestation](/jolt-relay/operations/attestation/) for what these change.

### `ATTESTATION_MODE`

`off`, `log` or `enforce`. Default `log`.

- `off`: attestation is not checked. Devices are recorded as `skipped`.
- `log`: attestation is checked and the outcome recorded per device, but a
  registration is never refused.
- `enforce`: a missing or failed attestation gets `403 attestation_failed`.

### `APP_ATTEST_TEAM_ID`

The Apple team the iOS app is signed by, for App Attest. Defaults to
`APNS_TEAM_ID`. Without either, App Attest outcomes are `unverified`.

### `PLAY_INTEGRITY_SERVICE_ACCOUNT`

A service account with access to the Play Integrity API, as JSON or base64.
Defaults to `FCM_SERVICE_ACCOUNT`. Without either, Play Integrity outcomes are
`unverified`.

### `PLAY_INTEGRITY_CERT_SHA256`

SHA-256 digests of the Android app's signing certificate, comma-separated, in
the form Play reports them. When set, an integrity verdict for an app signed
with any other certificate fails. Empty accepts any build Play recognizes.

## Limits

See [Fair use](/jolt-relay/guides/fair-use/).

### `LIMIT_PER_REGISTRATION_PER_DAY`, `LIMIT_PER_SERVER_PER_DAY`

Positive whole numbers. Unset, an admin sets them at `/admin/settings`, and
they default to `500` and `20000`. Set, they win and the admin page shows them
locked. Per-server overrides an admin sets on a server's page still apply on
top of either.

### `SERVER_REGISTRATION_OPEN`

Whether servers the relay has never seen may register themselves. Accepts
`true`/`false`, `1`/`0`, `yes`/`no` or `on`/`off`; anything else stops the
relay. Unset, an admin decides, and registration is open by default. Closing
it only affects new servers: they get `403 registration_closed`.

### Burst smoothing

In-memory token buckets, per relay process.

| Variable                               | Default | Meaning                                 |
| -------------------------------------- | ------- | --------------------------------------- |
| `BURST_SERVER_CAPACITY`                | `200`   | Messages a server can send in one burst |
| `BURST_SERVER_REFILL_PER_SECOND`       | `20`    | Sustained rate per server               |
| `BURST_REGISTRATION_CAPACITY`          | `20`    | Messages one registration can get in a burst |
| `BURST_REGISTRATION_REFILL_PER_SECOND` | `0.2`   | Sustained rate per registration         |

All four must be positive numbers.

### Per-address limits

In-memory token buckets per client address (per /64 for IPv6), per relay
process, on the endpoints apps call without credentials. Past them the
relay answers `429 rate_limited` with `Retry-After`. They are generous on
purpose: carrier NAT puts many phones behind one address.

| Variable                                 | Default | Meaning                                                  |
| ---------------------------------------- | ------- | -------------------------------------------------------- |
| `RATE_LIMIT_CHALLENGE_CAPACITY`          | `60`    | `GET /v1/challenge` calls one address can make in a burst |
| `RATE_LIMIT_CHALLENGE_REFILL_PER_SECOND` | `1`     | Sustained rate per address                               |
| `RATE_LIMIT_DEVICES_CAPACITY`            | `30`    | `POST /v1/devices` and `/v1/devices/unregister` calls, together, in a burst |
| `RATE_LIMIT_DEVICES_REFILL_PER_SECOND`   | `0.5`   | Sustained rate per address                               |

### `TRUST_PROXY_HOPS`

How many reverse proxies stand between the internet and the relay. The
per-address limits need the client's address, and behind a proxy the socket
only shows the proxy's.

- `0`, the default when the relay runs on its own (`pnpm dev`):
  `X-Forwarded-For` is ignored and the socket's address counts.
- `N`: the address `N` entries from the right of `X-Forwarded-For` counts.
  Each proxy appends the address it received the request from, so that is
  the one the outermost trusted proxy saw, and whatever a client wrote into
  the header itself is ignored.

The compose files set `1`, for their Caddy or Traefik. Add one for every
further proxy or load balancer in front. Too high a number lets a client
choose its own address, and so its own bucket; too low lumps every client
together behind the proxy's address. Make sure the app's port is only
reachable through the proxy, or a direct caller could forge the header.

## Retention

Read by the hourly [cron jobs](/jolt-relay/operations/cron/). All must be
positive whole numbers of days.

### `DEAD_REGISTRATION_RETENTION_DAYS`

How long revoked registrations, devices the provider retired, and devices
with no live registration are kept before they are deleted. Default `7`.

### `STATS_HOURLY_RETENTION_DAYS`, `STATS_DAILY_RETENTION_DAYS`

How long hourly message counts (`send_stats_hourly`) and their daily roll-up
(`send_stats_daily`) are kept. Defaults `90` and `730`.

### `AUDIT_LOG_RETENTION_DAYS`

How long admin audit log entries are kept. Default `365`.

## Error reporting

### `SENTRY_DSN`

Optional. When set, relay errors are reported to Sentry. When empty, Sentry is
not initialised.

## Seeding the first admin

### `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`

Read only by `pnpm db:seed-admin`, which creates an admin account, or promotes
an existing account with that email. `ADMIN_EMAIL` must be a valid email
address and `ADMIN_PASSWORD` at least 12 characters. `ADMIN_NAME` defaults to
`Admin`. In a container, pass them on the command line:

```bash
docker compose exec -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='at-least-12-chars' app pnpm db:seed-admin
```

## Images

### `RELAY_VERSION`

The tag of `ghcr.io/petrleocompel/jolt-relay` that the root `compose.yaml`
runs. Default `latest`. Set it to pin a release.

### `RELAY_IMAGE`

Only for the build-from-source files in `deploy/`. The full image reference
to run instead of building one, for example
`ghcr.io/petrleocompel/jolt-relay:latest`.
