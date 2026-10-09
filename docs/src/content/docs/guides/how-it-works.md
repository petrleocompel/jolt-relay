---
title: How it works
description: The path of a push through Jolt Relay, from a server's first registration to the app decrypting a poke.
---

Three parties take part in every relayed push:

- **jolt-server**, a self-hosted Jolt server. It decides that a push should go
  out and what it says.
- **the relay**, which holds the APNs key and Firebase service account for the
  official app builds and talks to Apple and Google.
- **the app** on the phone (iOS or Android), which registers with the relay,
  hands the result to its server and decrypts what arrives.

The relay is in the middle of the delivery path but not of the content. The
server and the app share a key the relay never receives.

## The flow at a glance

```text
 jolt-server                    relay                         app
 -----------                    -----                         ---
 1. POST /v1/servers  ────────▶  stores public key
    (JWT signed with the         returns serverId, limits
     server's Ed25519 key)
                                                     ◀──────  2. GET /api/v1/push/config
                                                                 from its jolt-server:
                                                                 transport "relay",
                                                                 relay URL, serverId
                                 GET /v1/challenge  ◀───────  3. asks for a challenge
                                 POST /v1/devices   ◀───────  4. provider token, appId,
                                 returns relayToken  ───────▶    serverId, attestation
 5. POST /api/v1/devices/  ◀──────────────────────────────── relayToken + payloadKey
    push-token
 6. encrypt envelope with
    payloadKey
 7. POST /v1/send  ───────────▶  8. checks JWT, envelope
                                    shape, registration,
                                    limits
                                 9. APNs alert + silent  ───▶ 10. decrypts with
                                    push, or FCM data            payloadKey, shows
                                    message                      notification, fires
                                                                 the stimulus
```

## Step by step

1. **The server registers.** On first use, jolt-server generates an Ed25519
   key pair and keeps it. It calls `POST /v1/servers` with its public key,
   authenticated by a short-lived JWT signed with the private key. The relay
   derives the `serverId` (`srv_…`) from the public key and stores the key.
   Registration is automatic: there is no sign-up, unless the operator has
   closed registration for new servers. The response carries the server's
   effective [daily limits](/jolt-relay/guides/fair-use/). Re-registering is
   idempotent and updates the server's version and, if the server opted in,
   its name and public URL.
2. **The app learns where to register.** After signing in, the app asks its
   jolt-server for its push configuration. A server that sends through the
   relay answers with transport `relay`, the relay URL and its `serverId`.
   The app only registers with relays on a built-in allow-list, so a server
   cannot redirect device tokens to a relay of its choosing.
3. **The app asks for a challenge.** `GET /v1/challenge` returns a
   single-use value valid for five minutes, used to bind the attestation to
   this registration.
4. **The app registers its device.** `POST /v1/devices` carries the raw APNs
   or FCM token, the platform, the APNs environment (iOS), the app's bundle ID
   or package (`appId`), the `serverId` and an App Attest or Play Integrity
   [attestation](/jolt-relay/operations/attestation/). The relay checks that
   the app is one it serves, that the server is known and not blocked, and
   that it can deliver through that provider. It stores the device and
   returns a fresh `relayToken` (`rt_…`). It keeps only the SHA-256 of that
   token. Registering the same device with the same server again revokes the
   previous `relayToken`.
5. **The app hands the token to its server.** The app generates a random
   32-byte `payloadKey` for this server and sends it, together with the
   `relayToken`, to its jolt-server. The relay never sees `payloadKey`. A
   phone signed in to several Jolt servers registers once per server and
   holds one `payloadKey` per server.
6. **The server encrypts.** When a poke (or a test push) is due, jolt-server
   builds the same JSON it would put in a direct push and seals it in an
   envelope with AES-256-GCM under that device's `payloadKey`. The
   additional authenticated data binds the ciphertext to the `serverId` and
   the message kind. See [Protocol](/jolt-relay/reference/protocol/#the-envelope).
7. **The server sends.** `POST /v1/send` carries up to 100 messages, each with
   a `relayToken`, the kind (`poke` or `test`), the envelope, and optionally a
   TTL and a collapse ID.
8. **The relay checks, per message:** that the message and envelope are well
   formed and within size, that the `relayToken` belongs to an active
   registration of **this** server, and that neither the burst buckets nor
   the daily quotas are exhausted. It cannot check what is inside the
   envelope, and does not try.
9. **The relay delivers.** For APNs it sends two pushes: an alert push with a
   localized fallback text and the envelope, and a silent background push
   with the envelope. For FCM it sends one high-priority data message. The
   provider's answer becomes the message's status (`ok`, `unregistered`,
   `rate_limited`, `transient` or `rejected`), returned in the same order as
   the request. A provider that reports a token gone retires the device and
   every registration on it.
10. **The app decrypts.** The app looks up the `payloadKey` for the `srv`
    named in the push, decrypts, and checks that the kind and `serverId`
    inside match the outside. If anything fails it drops the message; on iOS
    the alert still shows the fallback text. On success the iOS Notification
    Service Extension replaces the text with the real one, and the silent
    push or the Android data message can fire the stimulus.

## Why two pushes on iOS

iOS suppresses the background wake-up when a push also carries an alert, so
the relay sends them separately, the way jolt-server does when it pushes
directly:

- the **alert** push (`apns-push-type: alert`, priority 10) makes sure the
  person finds out, even if the silent one is throttled;
- the **silent** push (`apns-push-type: background`, priority 5) lets the app
  act without anyone touching the phone. iOS gives no delivery guarantee for
  it.

The silent push is skipped when the alert already came back `unregistered`.

## What happens when something goes wrong

| Situation                                         | What the server sees                         |
| ------------------------------------------------- | -------------------------------------------- |
| The app was uninstalled, or the token expired     | `unregistered` for that message              |
| The registration was replaced or deleted          | `unregistered`                               |
| The `relayToken` belongs to a different server    | `unregistered`, indistinguishable from above |
| A daily limit or burst bucket is used up          | `rate_limited`                               |
| Apple or Google answered 429 or 5xx, or timed out | `transient`                                  |
| Malformed or oversized envelope                   | `rejected`                                   |
| The relay itself is unreachable                   | a network error for the whole request        |
| The server's JWT is invalid or expired            | `401` for the whole request                  |
| The relay forgot the server                       | `404 unknown_server`; the server re-registers |
| The operator blocked the server                   | `403 server_blocked` on every request        |

jolt-server treats `rate_limited` and `transient` as retryable and records
the poke either way. A registration that comes back `unregistered` is
disabled on the server for good: if the app later posts the same
`relayToken`, jolt-server answers `410 relay_token_revoked`, and the app
registers with the relay again, with a fresh `payloadKey` (protocol C6, C8).
When an app replaces a registration for any reason, it removes the old one
on both sides, or the phone would get every poke twice (C7).
The [API overview](/jolt-relay/reference/api-overview/) lists every status and
error code.
