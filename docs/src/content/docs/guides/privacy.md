---
title: What the relay sees
description: Exactly what Jolt Relay learns about servers, devices and messages, what it stores, for how long, and what it cannot see.
---

The relay is built so that running it, or breaking into it, tells you as
little as possible about what people send each other. It has to know enough
to deliver a push and to keep the service fair. This page lists all of it.

## What the relay sees

**About a server:**

- its `serverId`, derived from its Ed25519 public key, and the public key;
- the jolt-server version it reports;
- its name and public URL, **only if the server's operator opted in** to
  sending them. A server that stops sending them has them cleared on its next
  registration;
- when it was last seen.

**About a device:**

- the raw APNs or FCM **provider token**. The relay needs it to deliver, and
  it never leaves the relay: servers only ever get a `relayToken`;
- the platform (`ios` or `android`), the APNs environment (`production` or
  `sandbox`) and the `appId` (bundle ID or Android package);
- for iOS, the App Attest outcome: `verified`, `failed`, `missing`,
  `unverified` or `skipped`, with a short reason when it is not `verified`.
  Android devices have no attestation, so nothing is recorded for them. See
  [Attestation](@BASE@/operations/attestation/);
- which servers it registered with, as one registration per server.

**About a message:**

- which server sent it and to which registration;
- its kind, `poke` or `test`;
- the envelope's size;
- when it was sent, and the outcome (`ok`, `unregistered`, `rate_limited`,
  `transient`, `rejected`).

The relay also sees the network address of whoever connects to it, as every
web service does. For the endpoints apps call without credentials, it keys
its [per-address limits](@BASE@/guides/fair-use/#per-address-limits) on
that address (on the /64 for IPv6). Those counters live only in the relay
process's memory, are dropped within minutes of the address going quiet, and
are lost on every restart; the address is never written to the database or
the logs, and never recorded with servers, devices or messages. A reverse
proxy in front of the relay may log requests, depending on how its operator
configured it. A `relayToken` is never part of a URL, so it is not in those
logs either.

## What the relay does not see

- **What is in a poke.** Not the stimulus (zap, vibe or beep), not its
  intensity, not the sender's or recipient's handle, not the alert text.
  All of that is inside the envelope.
- **The envelope's contents.** The envelope is AES-256-GCM, sealed with a
  `payloadKey` that the app generated and gave only to its own jolt-server.
  The relay never receives that key, never decrypts, and only checks that the
  envelope has the right shape and fits the size limit.
- **Who the people are.** There are no user accounts on the relay. A device
  is a provider token, not a person. The relay cannot tell which Jolt user a
  device belongs to, or link a device to a handle.
- **The friend graph.** The relay sees that a server sends to a registration.
  It does not see who on that server sent it.
- **Anything from Google about an Android phone.** The relay never asks
  Google to vouch for an Android device: there is no Play Integrity check, so
  Google learns nothing from the relay about who registers, and Jolt works
  the same whether it was installed from Google Play or from an APK.

The iOS alert push carries only a localized fallback text
(`PUSH_FALLBACK_TITLE`, `PUSH_FALLBACK_POKE_BODY` or `PUSH_FALLBACK_TEST_BODY`)
and the envelope. The app replaces the text after decrypting: decrypted
content always wins over anything the relay put outside the envelope. And
while an app is registered through a relay, it drops any poke or test that
arrives without an envelope at all, so nobody on the path, relay included,
can make it fire a stimulus with content of their own (protocol C9).

## What is stored, and for how long

| Data                                          | Where                           | Kept                                                                                 |
| --------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| Server public key, id, version, opt-in name and URL | `server`                  | Until an operator deletes it                                                         |
| Provider token, platform, environment, appId, attestation outcome | `device`     | While it has a live registration; see below                                          |
| SHA-256 of each `relayToken`                  | `registration`                  | While active; revoked ones are deleted after 7 days                                  |
| Message counts per server, hour, kind, provider and outcome | `send_stats_hourly` | 90 days                                                                              |
| The same counts per UTC day                   | `send_stats_daily`              | 730 days                                                                             |
| Daily limit counters                          | `usage_daily`                   | 2 days                                                                               |
| Spent attestation challenges                  | `used_challenge`                | Until they would have expired anyway                                                 |
| Admin actions                                 | `admin_audit_log`               | 365 days                                                                             |

Specifically:

- **Only a hash of the `relayToken` is stored.** A copy of the database does
  not contain a single token a server could send with.
- **No per-message log.** The relay counts messages. There is no table, and no
  log line, with one row per message. Envelopes are never written anywhere.
- **Logs show token suffixes only.** Where a log line has to identify a
  token, it shows its last six characters. Provider failures are logged as
  the provider's reason with a count, without tokens or envelope content.
- **Dead devices go away.** A device whose provider reported the token gone,
  or that has no live registration and has not registered again for 7 days,
  is deleted. Revoked registrations are deleted 7 days after revocation. See
  [Cron jobs](@BASE@/operations/cron/).

The retention periods above are the defaults. A relay operator can change
them; see [Configuration](@BASE@/operations/configuration/#retention).

## A leaked `relayToken`

A `relayToken` is only useful to the server it was issued for. When another
server sends with it, the relay answers `unregistered`, exactly what it
answers for a revoked, unknown or dead token. The other server cannot even
learn that the token is real, and the message does not count against anyone's
limits.

To send with a `relayToken`, a server must authenticate with the private key
of the `serverId` the registration belongs to.

## What a self-hosted server sees

A jolt-server that sends through the relay gets, per device, a `relayToken`
and the `payloadKey` the app chose for it. It never sees the raw APNs or FCM
token, so it cannot push to the device except through the relay, and only
under its own identity. When the app signs out, it can revoke its
registration with `POST /v1/devices/unregister`, after which the
`relayToken` stops working. The token travels in the request body, not the
URL, so it never lands in an access log on the way.

## What the operator of a relay can do

The relay operator, through the [admin UI](@BASE@/operations/admin/), can
see the counts per server and per outcome, device aggregates by platform,
environment and attestation outcome, and recent attestation failures by token
suffix. The operator can block a server and change its limits. The operator
cannot read messages: the relay has nothing to read them with.

## Why Android has no attestation

On iOS, App Attest lets the relay check that a registration comes from the
real app on a real iPhone. Android's counterpart, Play Integrity, only
vouches for apps installed through Google Play, and Jolt is also distributed
outside it, for example as an APK on a GitHub release. Requiring it would
shut those people out and would make Google a party to every registration,
so Android registrations carry no attestation at all (protocol C22).

Abuse is held back by limits instead: per-address limits on the endpoints
apps call without credentials, which answer `429 rate_limited` with
`Retry-After`, and the daily and burst limits on what a server can send to a
registration. See [Fair use](@BASE@/guides/fair-use/).
