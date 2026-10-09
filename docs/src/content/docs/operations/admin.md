---
title: Admin UI
description: The operator's admin UI at /admin. Traffic and error charts, servers with blocking and per-server limits, device aggregates, settings and the audit log.
---

The relay has a small admin UI at `/admin`, for example
`https://relay.example/admin`, for the people operating it. It shows counts
and aggregates, the only things the relay stores about traffic. It does not
show messages, and it does not list individual devices.

## Signing in

There is no public sign-up. Create the first admin with the seed script:

```bash
docker compose exec -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='at-least-12-chars' app pnpm db:seed-admin
```

The script is safe to run again: if an account with that email already
exists, it is promoted to admin. Run it again with another email to add
another admin. Sign in at `/login`.

If sign-in keeps bouncing back to the login page with a correct password, the
origin in your browser is not the one the relay expects. Set `PUBLIC_URL` or
`TRUSTED_ORIGINS`; see [Configuration](/jolt-relay/operations/configuration/#admin-authentication).

## Overview

- Messages and error rate (`transient` plus `rejected`) for the last 24
  hours, with the 30-day figure next to them.
- Active servers, meaning servers that sent anything, in the last 24 hours
  and 30 days, and how many are registered and blocked.
- Registered devices with a live registration, and how many were sent to in
  the last 30 days.
- A chart of messages by outcome for the last 24 hours, by hour, and for the
  last 30 days, by day.
- Outcomes per provider (APNs, FCM, and `none` for messages that matched no
  registration) for 24 hours and 30 days. A rising error rate for one
  provider usually points at its credentials or an outage on its side.

## Servers

The list shows every server the relay knows, most recently seen first, with:

- its `serverId`, and its name, public URL and version if it sent them;
- active registrations;
- messages sent in the last 24 hours and 7 days;
- errors (`transient` and `rejected`) and limit hits (`rate_limited`) in the
  last 7 days;
- when it was last seen, and whether it is blocked.

A server's page adds its own 24-hour and 30-day charts and recent admin
actions on it, and lets you:

- **Block or unblock** it, with an optional reason. A blocked server gets
  `403 server_blocked` on every request, and devices cannot register for it.
  The reason is for operators; the server is not told.
- **Override its daily limits.** Leave a field empty to follow the global
  value. See [Fair use](/jolt-relay/guides/fair-use/).
- **Keep a note**, visible only to operators.

## Devices

Devices are shown in aggregate only: counts by platform, APNs environment and
attestation outcome, with how many still have a live registration and how
many the provider retired. Below that are the 50 most recent attestation
failures, with the platform, `appId`, environment, the reason and the last
characters of the token, so you can see
whether one cause dominates before switching
[attestation](/jolt-relay/operations/attestation/#moving-to-enforce) to
`enforce`.

## Settings

- **Global daily limits** per registration and per server.
- **Server registration**: open, or closed to servers the relay has not seen
  before.
- **Attestation and providers**, read-only: the attestation mode, whether
  App Attest and Play Integrity can be checked, the allowed app IDs, and
  which providers are live. These come from environment variables.

A setting pinned by an environment variable (`LIMIT_PER_REGISTRATION_PER_DAY`,
`LIMIT_PER_SERVER_PER_DAY`, `SERVER_REGISTRATION_OPEN`) is shown as locked
and cannot be changed here. See
[Configuration](/jolt-relay/operations/configuration/#settings-an-environment-variable-locks).

## Audit log

Every change made in the admin UI is recorded: who, when, what and on which
server, with the old and new values where that applies. Entries are kept for
`AUDIT_LOG_RETENTION_DAYS`, 365 days by default, and stay readable after the
admin's account is deleted.
