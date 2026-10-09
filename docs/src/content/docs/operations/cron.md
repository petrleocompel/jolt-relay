---
title: Cron jobs
description: The hourly jobs that delete dead registrations and devices, roll up and prune statistics, and clean up counters, challenges and the audit log.
---

The relay does its housekeeping in a separate process. In the compose stack,
the `cron` service runs `pnpm cron` once an hour, which runs every job once,
in order. A job that fails is logged and the others still run. Every job is
safe to run again at any time.

```bash
docker compose exec cron pnpm cron --list                         # list the jobs
docker compose exec cron pnpm cron --once rollup-stats            # run one job now
```

Each run logs one line per job, for example
`[cron] prune-revoked-registrations: pruned 12 revoked registration(s)`.

## Jobs

| Job                           | What it deletes or does                                                                                              | Window                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `prune-revoked-registrations` | Registrations that were replaced, deleted by the app, or retired because the provider reported the token gone.       | `DEAD_REGISTRATION_RETENTION_DAYS`, `7`  |
| `cull-dead-devices`           | Devices whose provider reported the token gone, and devices with no live registration that have not registered again. | `DEAD_REGISTRATION_RETENTION_DAYS`, `7`  |
| `rollup-stats`                | Recomputes daily message counts from the hourly ones for the last 3 complete UTC days.                               | 3 days                                   |
| `prune-stats`                 | Hourly message counts, and daily ones.                                                                               | `STATS_HOURLY_RETENTION_DAYS`, `90`; `STATS_DAILY_RETENTION_DAYS`, `730` |
| `expire-challenges`           | Spent attestation challenges past their expiry.                                                                      | 5 minutes after issue                    |
| `prune-usage-counters`        | Daily limit counters for days that are over.                                                                         | 2 days                                   |
| `prune-audit-log`             | Admin audit log entries.                                                                                             | `AUDIT_LOG_RETENTION_DAYS`, `365`        |

### `prune-revoked-registrations`

Until it is deleted, a revoked registration answers `unregistered`, exactly
like a token that never existed. Deleting it therefore changes nothing for
any server; it only stops the table from growing.

### `cull-dead-devices`

A device is deleted when either:

- the provider reported its token gone (APNs `410` or `BadDeviceToken`, FCM
  `UNREGISTERED`) more than 7 days ago; or
- it has no live registration with any server, and the app has not
  registered it again for 7 days.

An app that registers a token again in the meantime brings the device back to
life: re-registration clears the provider's verdict. Deleting dead tokens
matters because Apple throttles providers that keep pushing to them.

### `rollup-stats`

Sums `send_stats_hourly` into `send_stats_daily` for each of the last three
complete UTC days, overwriting what was there. Running it twice gives the
same result, and three days of overlap means the daily numbers survive a
cron outage of up to two days. The current, incomplete day is not rolled up
until it is over.

### `prune-stats`

Deletes hourly counts older than 90 days and daily counts older than 730 days.
The admin UI's charts read the hourly counts for the last 24 hours and the
last 30 days, so `STATS_HOURLY_RETENTION_DAYS` should stay above 30.

## Running outside Compose

`pnpm cron` reads the same environment as the relay, including
`DATABASE_URL`. Any scheduler that runs it once an hour works, for example a
systemd timer or a Kubernetes CronJob. One scheduler is enough even with
several `app` instances: the jobs work on the shared database.
