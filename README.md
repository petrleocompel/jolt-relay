# Jolt Relay

**Push relay for Jolt: self-hosted Jolt servers reach the official app builds
through APNs and FCM, without Apple or Google credentials of their own, and
without the relay being able to read what they send.**

[![CI][ci-badge]][ci]
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-00E676)](LICENSE)
[![Docs][docs-badge]][docs]

Push notifications to an iOS app can only be sent with the app publisher's
APNs key, so a self-hosted [jolt-server](https://github.com/petrleocompel/jolt-server)
cannot push to the official Jolt app by itself. The relay holds that key (and,
for Android, the Firebase service account) and forwards on the server's
behalf, the way Home Assistant's push relay does for its companion apps.

## How it works

1. A jolt-server generates an Ed25519 key and registers itself
   (`POST /v1/servers`). Its id, `srv_…`, is derived from the key.
2. The app registers its push token with the relay for that one server
   (`POST /v1/devices`) and gets a `relayToken` back. It hands the token and a
   fresh AES key to its server, never to the relay.
3. The server encrypts each poke with that key and sends the ciphertext with
   the `relayToken` (`POST /v1/send`, signed with its key).
4. The relay turns it into an APNs alert + silent pair, or an FCM data
   message. The app decrypts it; if it cannot, the user still sees a
   localized "you were poked" fallback.

## What the relay sees

- **Sees:** which server sent a message, to which registration, its kind
  (`poke` or `test`), its size and when. The device's push token, which it
  needs to deliver and never gives to servers.
- **Does not see:** what a poke says, who sent it to whom, or anything else
  inside the AES-256-GCM envelope.
- **Keeps:** only the SHA-256 of each `relayToken`, and message *counts* per
  server and hour. There is no per-message log. A leaked `relayToken` is
  useless to any server but the one it was issued for.

The [privacy page][docs-privacy]
goes through it in detail.

## Fair use

500 messages per registration and 20 000 per server per UTC day, plus burst
smoothing. Servers learn their limits when they register; an operator can
change them globally or per server, and can block a server. See
[fair use][docs-fair-use].

## Running a relay

You only need your own relay if you build your own app (a fork with its own
bundle ID and APNs key): the official apps only talk to the relays built into
them. See [forks][docs-forks].

Put [`compose.yaml`][raw-compose] and [`.env.example`][raw-env-example], saved
as `.env`, into an empty directory, set `APP_HOST`, `BETTER_AUTH_SECRET`,
`POSTGRES_PASSWORD` and the `APNS_*` values in `.env`, and start it:

```bash
docker compose up -d
docker compose exec -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='at-least-12-chars' app pnpm db:seed-admin
curl https://relay.example/healthz
```

The admin UI is at `/admin`. [Deploy][docs-deploy]
and [configuration][docs-configuration]
cover every variable, APNs and FCM credentials, attestation and backups.

| Variable | Default | Purpose |
| --- | --- | --- |
| `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8` | none | APNs token auth. In production, iOS registrations are refused until all three are set |
| `FCM_SERVICE_ACCOUNT` | none | Firebase service account (JSON or base64). Optional; Android is refused without it |
| `ALLOWED_APP_IDS` | `cz.peelco.jolt` | Bundle IDs and packages devices may register for |
| `ATTESTATION_MODE` | `log` | iOS App Attest: `off`, `log` (check and record, never refuse) or `enforce`. Android has none |
| `LIMIT_PER_REGISTRATION_PER_DAY`, `LIMIT_PER_SERVER_PER_DAY` | unset (500, 20 000) | Pin the daily limits; unset lets an admin change them |
| `RELAY_VERSION` | `latest` | Image tag to run |

## Development

Requires Node 22, pnpm (`corepack enable`) and Docker for Postgres.

```bash
cp .env.example .env          # set BETTER_AUTH_SECRET at minimum
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml up -d db
pnpm install
pnpm db:migrate
pnpm db:seed-admin            # needs ADMIN_EMAIL + ADMIN_PASSWORD in the environment
pnpm dev                      # http://localhost:3000
pnpm smoke                    # in another terminal: walks the whole API
```

Without APNs credentials the development server logs pushes instead of
sending them.

| Command | Purpose |
| --- | --- |
| `pnpm lint` / `pnpm typecheck` | ESLint and TypeScript (run `pnpm generate-routes` first) |
| `pnpm test` | Vitest: spec vectors, JWTs, providers, limits, the send flow, attestation |
| `pnpm openapi:check` | Fail when the spec, `src/api/schemas.ts` and the route files disagree |
| `pnpm smoke` | Register a server and a device against a running relay and send to it |
| `pnpm db:generate` / `db:migrate` / `db:studio` | Drizzle migrations and studio |
| `pnpm cron --list` / `pnpm cron --once <job>` | List or run the retention jobs |

### Project layout

```text
spec/                  protocol v1 and its test vectors, shared with jolt-server and the apps
openapi/relay-v1.yaml  canonical HTTP contract
src/routes/v1/         the API: servers, challenge, devices, send
src/protocol/          server ids, relay tokens, envelope checks, server JWTs
src/providers/         PushProvider, APNs, FCM and the console stand-in
src/attestation/       App Attest (iOS; Android carries no attestation)
src/services/          sending, limits, registration, settings, stats
src/routes/admin.*     the admin UI
src/db/                Drizzle schema; migrations live in drizzle/
src/cron/              retention and cleanup jobs
deploy/                compose files for development and building from source
docs/                  documentation site (Astro Starlight)
```

Stack: TanStack Start on Nitro, Drizzle ORM with Postgres, Better Auth,
shadcn/ui with Recharts.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md):
first-time contributors sign the [CLA](CLA.md) once, by commenting on their PR.
Please report security issues privately, as described in
[SECURITY.md](SECURITY.md).

## License

[AGPL-3.0-only](LICENSE). You can run, modify and share it; if you run a
modified version as a network service, you have to offer its source to its
users. The license covers the code, not the Jolt name or logo.

Jolt is not affiliated with or endorsed by Pavlok.

<!--
  Every link to the GitHub repository and the docs site is defined here, and
  only here, so that renaming the repository means editing this block (and
  docs/repo.config.mjs for the docs site).
-->

[ci]: https://github.com/petrleocompel/jolt-relay/actions/workflows/ci.yml
[ci-badge]: https://github.com/petrleocompel/jolt-relay/actions/workflows/ci.yml/badge.svg
[docs]: https://petrleocompel.github.io/jolt-relay/
[docs-badge]: https://img.shields.io/badge/docs-petrleocompel.github.io%2Fjolt--relay-00E676
[docs-privacy]: https://petrleocompel.github.io/jolt-relay/guides/privacy/
[docs-fair-use]: https://petrleocompel.github.io/jolt-relay/guides/fair-use/
[docs-forks]: https://petrleocompel.github.io/jolt-relay/self-hosting/forks/
[docs-deploy]: https://petrleocompel.github.io/jolt-relay/operations/deploy/
[docs-configuration]: https://petrleocompel.github.io/jolt-relay/operations/configuration/
[raw-compose]: https://raw.githubusercontent.com/petrleocompel/jolt-relay/main/compose.yaml
[raw-env-example]: https://raw.githubusercontent.com/petrleocompel/jolt-relay/main/.env.example
