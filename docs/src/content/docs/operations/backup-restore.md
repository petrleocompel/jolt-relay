---
title: Backup & restore
description: Back up the relay's Postgres database with pg_dump, restore it with psql, and know which data matters.
---

Everything the relay knows lives in Postgres: registered servers and their
keys, devices and their registrations, App Attest keys, limits, settings,
statistics and the admin accounts. The credentials it delivers with do not:
they are in your `.env`.

The commands below assume the default `POSTGRES_USER` and `POSTGRES_DB`
(`relay`). Replace them if you changed those values. Run them from the
directory that holds `compose.yaml`.

## Back up

```bash
docker compose exec -T db pg_dump -U relay relay | gzip > relay-$(date +%F).sql.gz
```

Also keep a copy, somewhere private, of what is not in the database:

- `.env`, with `BETTER_AUTH_SECRET` and every other setting;
- the APNs `.p8` key (or the `APNS_KEY_P8` value). Apple lets you download a
  key only once; if it is lost, create a new one and revoke the old;
- the Firebase and Play Integrity service account keys. These can be
  re-issued in the Google Cloud console.

## What matters

| Data                                                     | If you lose it                                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `server`: server ids and public keys                     | Every server gets `404 unknown_server` and re-registers on its own. Their blocks, limit overrides and notes are gone, and so are their registrations. |
| `device`, `registration`: provider tokens and `relayToken` hashes | Every `relayToken` in every jolt-server stops working (`unregistered`). Each device has to register again, for each server, before it gets pushes. |
| `app_attest_key`                                         | iOS registrations fail attestation (refused under `enforce`) until the app attests a new key. |
| `relay_setting`, `user`                                  | Settings fall back to their defaults; admins have to be seeded again.                                            |
| `send_stats_hourly`, `send_stats_daily`, `usage_daily`, `used_challenge`, `admin_audit_log` | History and counters only. Expendable. |

The registrations are what matter most. Losing them is not a security
problem, but for the people using Jolt it means pushes silently stop until
their app registers again.

Restoring an older backup has a milder version of the same effect: devices
registered, or registered again, after the backup was taken answer
`unregistered` until they register once more.

## Restore

Restore into a running `db` container:

```bash
gunzip -c relay-2026-10-01.sql.gz | docker compose exec -T db psql -U relay relay
```

To restore onto a new machine, start only the database first, restore, then
start everything else so `migrate` brings the schema up to date for the image
you run:

```bash
docker compose up -d db
gunzip -c relay-2026-10-01.sql.gz | docker compose exec -T db psql -U relay relay
docker compose up -d
```

Use the same `.env`, in particular the same `BETTER_AUTH_SECRET`; a different
one only logs admins out and invalidates challenges issued in the last five
minutes, but there is no reason to change it during a move.

## Volumes

The Postgres data lives in a named volume mounted at
`/var/lib/postgresql/data` in `db`. Caddy keeps its certificates in volumes of
its own. Only the database volume holds relay data, and the `pg_dump` above is
the way to back it up. Removing the volumes, for example with
`docker compose down -v`, deletes the database.
