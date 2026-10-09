---
title: Fair use and limits
description: The daily limits, burst smoothing and request limits Jolt Relay applies, what rate_limited means, and what gets a server blocked.
---

The relay is shared by every Jolt server that uses it, and Apple and Google
throttle providers that send too much. The limits below keep one server, or
one runaway loop, from spoiling delivery for everyone else. They are far
above what people poking their friends ever send.

## Daily limits

| Limit                         | Default | Counted per                    |
| ----------------------------- | ------- | ------------------------------ |
| Messages per registration     | 500     | registration (device × server), UTC day |
| Messages per server           | 20 000  | server, UTC day                |

- The day is the UTC calendar day. Counters reset at 00:00 UTC.
- The counters live in Postgres, so they hold across restarts and across
  several relay instances.
- A message counts against both limits once the relay hands it to Apple or
  Google, whatever the provider answers. A message that is `rejected` for its
  shape, that comes back `unregistered` because the registration does not
  exist or is another server's, or that is refused by a burst bucket, does
  not count.
- The relay operator can change both limits for everyone, or override them
  for one server, for example a large community instance. See
  [Admin UI](@BASE@/operations/admin/#servers).

`POST /v1/servers` returns the limits that apply to the calling server, so a
server can read its own:

```json
{
  "serverId": "srv_…",
  "status": "active",
  "limits": { "perRegistrationPerDay": 500, "perServerPerDay": 20000 }
}
```

## Burst smoothing

On top of the daily limits, each relay process keeps two token buckets in
memory:

| Bucket           | Capacity | Refill            | Sustained rate        |
| ---------------- | -------- | ----------------- | --------------------- |
| Per server       | 200      | 20 per second     | 20 messages a second  |
| Per registration | 20       | 0.2 per second    | one message every 5 s |

A bucket starts full. Each message takes one token from the server's bucket
and then one from the registration's. When either is empty, the message comes
back `rate_limited`. Normal use never notices: twenty pokes to one phone in a
row go straight through, and the bucket refills in under two minutes.

The buckets only smooth spikes, such as a script that would burn a day's
quota in one second. They are per process and reset when the relay restarts,
so they are not a precise guarantee. The operator can change the capacities
and refill rates; see
[Configuration](@BASE@/operations/configuration/#burst-smoothing).

## `rate_limited`

When a limit stops a message, its status in the `POST /v1/send` response is
`rate_limited`. The rest of the batch is unaffected: limits apply per message,
not per request.

jolt-server treats `rate_limited` like `transient`: the poke is still
recorded, and the push may be retried later. Retrying immediately does not
help. A burst bucket needs seconds to refill, and a daily limit only resets
at midnight UTC.

## Per-address limits

The endpoints apps call without credentials are limited per client address
(per /64 for IPv6), in memory, per relay process:

| Endpoints                                              | Burst | Sustained       |
| ------------------------------------------------------ | ----- | --------------- |
| `GET /v1/challenge`                                     | 60    | 1 per second    |
| `POST /v1/devices` and `POST /v1/devices/unregister`, together | 30 | 1 every 2 seconds |

Past them the relay answers `429 rate_limited` with a `Retry-After` header,
and the app waits at least that long and keeps its current registration in
the meantime (protocol C21). An app registers a handful of times a day
at most, and many phones can share one carrier address, so these only ever
stop floods. Operators can change them; see
[Configuration](@BASE@/operations/configuration/#per-address-limits).
They do not apply to `/v1/send`, which servers authenticate for and which
has its own limits above.

For Android these limits are the main protection against made-up
registrations: Android carries no attestation, because Jolt is also installed
from outside Google Play (protocol C22; see
[Attestation](@BASE@/operations/attestation/#android)).

## Request limits

| Limit                       | Value              | When exceeded                                  |
| --------------------------- | ------------------ | ---------------------------------------------- |
| Messages per `POST /v1/send` | 100               | `413 too_many_messages` for the whole request  |
| Request body                | 1 MiB              | `413 payload_too_large`                        |
| Serialized envelope         | 3 072 bytes        | `rejected` for that message                    |
| `ttlSeconds`                | default 3 600, max 86 400 | `rejected` for that message             |
| `collapseId`                | up to 64 characters | `rejected` for that message                   |

The envelope limit leaves room inside the 4 KiB payload limit that both APNs
and FCM apply, once the relay has wrapped the envelope in its own keys.

## Blocking

A relay operator can block a server. A blocked server gets
`403 server_blocked` on every request that identifies it: sending,
re-registering, and devices trying to register for it. The block takes effect
immediately. The operator can note a reason for the block; the server is not
told what it is.

The operator of the official relay blocks servers that:

- send spam or unsolicited pushes to people who did not ask for them;
- try to use the relay for anything other than Jolt;
- deliberately hammer the relay or try to work around its limits, for
  example by registering many server keys;
- probe for other servers' `relayToken`s or otherwise attack the service.

Hitting a limit by accident does not get a server blocked. If your server was
blocked and you think it was a mistake, open an issue on
[GitHub](@REPO_URL@/issues).

A relay can also be closed to new servers. A server the relay has never seen
then gets `403 registration_closed` from `POST /v1/servers`. Servers that are
already registered are not affected.
