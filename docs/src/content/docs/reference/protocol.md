---
title: Protocol
description: A summary of Jolt Relay protocol v1, the contract between the relay, jolt-server and the apps. Identifiers, the encrypted envelope and what is sent to APNs and FCM.
---

Protocol v1 is the shared contract between the relay, jolt-server and the
iOS and Android apps. The normative text is
[`spec/protocol-v1.md`](https://github.com/petrleocompel/jolt-relay/blob/main/spec/protocol-v1.md),
and the JSON test vectors in
[`spec/vectors/`](https://github.com/petrleocompel/jolt-relay/tree/main/spec/vectors)
are normative too: every implementation tests itself against them. This page
summarizes the spec; where the two disagree, the spec wins.

The HTTP shapes are in [`openapi/relay-v1.yaml`](https://github.com/petrleocompel/jolt-relay/blob/main/openapi/relay-v1.yaml),
which must agree with the spec. See the [API overview](/jolt-relay/reference/api-overview/).

## Goals

- A self-hosted jolt-server can push to the official app builds without any
  Apple or Google credentials.
- The relay never sees poke content. It sees which server sent a message, to
  which registration, what kind it is, its size and when it was sent.
- A self-hosted server never sees the raw APNs or FCM token.
- A leaked `relayToken` is useless to any server other than the one it was
  issued for.
- The protocol is platform-neutral: Android (FCM) is a second provider, not a
  protocol change.

## Identifiers

| Name         | Format                                                                                                 | Created by                                       |
| ------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `serverId`   | `srv_` + lowercase base32 (RFC 4648, no padding) of the first 16 bytes of SHA-256 over the raw 32-byte Ed25519 public key. 30 characters. | Derived by both sides from the server's public key. |
| `relayToken` | `rt_` + base64url of 32 random bytes                                                                    | The relay, at device registration. It stores only SHA-256 of the token. |
| `payloadKey` | 32 random bytes, sent as base64url                                                                     | The app, once per (device, server) registration. |
| `kid`        | base64url of the first 8 bytes of SHA-256(`payloadKey`)                                                | Derived.                                         |

Because `serverId` is derived from the key, a server cannot claim an id it does
not hold the key for. The derivation is pinned by `spec/vectors/server-id.json`.

## Server identity

jolt-server generates an Ed25519 key pair on first use and keeps it. Every
request to the relay carries a JWT signed with it: header
`{"alg":"EdDSA","typ":"JWT","kid":"<serverId>"}`, claims `iss` (the
`serverId`), `aud` (`jolt-relay`), `iat` and `exp`, with `exp - iat` at most
300 seconds. The relay allows 60 seconds of clock skew. Details are in the
[API overview](/jolt-relay/reference/api-overview/#server-authentication).

`POST /v1/servers` registers the key, signed by that same key as proof of
possession. `publicKey` is required; `name` (up to 80 characters) and
`publicUrl` (an https URL) are opt-in on the server's side, and `version` is
always sent. Registering again is idempotent and updates those fields.

## Device registration

1. The app calls `GET /v1/challenge` and gets a single-use challenge, valid
   for five minutes.
2. The app calls `POST /v1/devices` with:

   | Field         | Value                                                                 |
   | ------------- | --------------------------------------------------------------------- |
   | `platform`    | `ios` or `android`                                                    |
   | `provider`    | `apns` for `ios`, `fcm` for `android`                                 |
   | `token`       | the APNs device token (hex) or FCM registration token                 |
   | `environment` | `production` or `sandbox`; required for `apns`, ignored for `fcm`     |
   | `appId`       | the bundle ID or Android package; must be on the relay's allow-list   |
   | `serverId`    | the server this registration is for                                   |
   | `attestation` | App Attest on iOS, Play Integrity on Android                          |

3. The relay answers `201 {"relayToken":"rt_…"}`. Registering the same
   provider token with the same server again returns a new `relayToken` and
   revokes the old one.

For both attestation types, the client data is the UTF-8 string
`jolt-relay-v1|<challenge>|<token>|<serverId>`, which binds the attestation to
this challenge, this provider token and this server. See
[Attestation](/jolt-relay/operations/attestation/).

`POST /v1/devices/unregister` with `{"relayToken":"rt_…"}` revokes a
registration. Possession of the token is the authorization, and the answer is
`204` even for an unknown token. The token is in the body rather than the path
so it stays out of access logs; the first draft's
`DELETE /v1/devices/{relayToken}` does not exist (C5).

## Sending

`POST /v1/send` carries up to 100 messages:

```json
{
  "messages": [
    {
      "relayToken": "rt_…",
      "kind": "poke",
      "envelope": { "v": 1, "kid": "…", "n": "…", "ct": "…" },
      "ttlSeconds": 3600,
      "collapseId": "optional, max 64 chars"
    }
  ]
}
```

`kind` is `poke` or `test`. `ttlSeconds` defaults to 3600 and may be at most
86 400. The response has one status per message, in order; see
[Per-message statuses](/jolt-relay/reference/api-overview/#per-message-statuses).

## The envelope

```json
{ "v": 1, "kid": "<base64url 8 bytes>", "n": "<base64url 12-byte nonce>", "ct": "<base64url ciphertext || 16-byte GCM tag>" }
```

- **Algorithm:** AES-256-GCM with the registration's `payloadKey`.
- **Nonce:** 12 random bytes, fresh for every envelope.
- **Additional authenticated data:** the UTF-8 bytes of
  `jolt-push-v1|<serverId>|<kind>`. This binds the ciphertext to the server
  and the message kind, so an envelope cannot be replayed as another kind or
  through another server.
- **Plaintext:** UTF-8 JSON, the same object jolt-server puts in a direct APNs
  push without `aps`: `{"type":"poke","poke":{…}}` or
  `{"type":"test","test":{…}}`. Both payloads also carry `serverId`.

The relay checks only the shape: `v` is 1, `kid` decodes to 8 bytes, `n` to 12
bytes, `ct` to at least the 16-byte tag, and the serialized envelope is at
most 3 072 bytes. It passes on exactly those four keys, dropping anything
else a server added. It cannot decrypt.

The receiving app:

1. looks up `payloadKey` for the `srv` named in the push, and `kid`;
2. decrypts with the additional data built from `srv` and `type`;
3. checks that the decrypted `type` equals the outer `type`;
4. checks that `serverId` in the plaintext equals `srv`.

If any step fails, it drops the message. An alert push then still shows its
localized fallback text. `spec/vectors/envelope-v1.json` has two positive and
two negative cases.

## What the relay sends to providers

### APNs

Two pushes per message, to `api.push.apple.com` or
`api.sandbox.push.apple.com` depending on the device's environment, with the
device's `appId` as `apns-topic` and an expiry of now plus `ttlSeconds`.

1. An **alert** push, `apns-push-type: alert`, priority 10, with
   `apns-collapse-id` set to `collapseId` when given:

   ```json
   {
     "aps": {
       "alert": { "title-loc-key": "PUSH_FALLBACK_TITLE", "loc-key": "PUSH_FALLBACK_POKE_BODY" },
       "mutable-content": 1,
       "sound": "default"
     },
     "type": "poke",
     "srv": "srv_…",
     "enc": { "v": 1, "kid": "…", "n": "…", "ct": "…" }
   }
   ```

   For `kind: "test"`, `loc-key` is `PUSH_FALLBACK_TEST_BODY` and `type` is
   `test`. `mutable-content` lets the Notification Service Extension decrypt
   and replace the text.
2. A **silent** push, `apns-push-type: background`, priority 5:

   ```json
   { "aps": { "content-available": 1 }, "type": "poke", "srv": "srv_…", "enc": { … } }
   ```

   It is skipped when the alert came back unregistered.

APNs `410`, and `400` with `BadDeviceToken`, mean the token is gone: the
message is `unregistered` and the device is retired. `429` and `5xx` are
`transient`. Anything else is `rejected`.

### FCM

One high-priority data message through the FCM HTTP v1 API:

```json
{
  "message": {
    "token": "…",
    "android": { "priority": "high", "ttl": "3600s" },
    "data": { "type": "poke", "srv": "srv_…", "enc": "<envelope as a JSON string>" }
  }
}
```

There is no notification block, and no `collapse_key`: `collapseId` only
reaches APNs (C4). The Android app decrypts the message, shows the
notification itself and fires the stimulus; when it cannot decrypt, it shows a
localized generic notification and fires nothing (C10). `UNREGISTERED`,
`SENDER_ID_MISMATCH` and `404` are `unregistered`; `QUOTA_EXCEEDED`,
`UNAVAILABLE`, `INTERNAL`, `429` and `5xx` are `transient`; anything else is
`rejected`.

## jolt-server and the apps

The spec also defines what changes between jolt-server and the apps:

- `GET /api/v1/push/config` on jolt-server tells the app whether the server
  pushes directly through APNs (`apns`), through a relay (`relay`, with the
  relay URL and `serverId`), or not at all (`none`).
- `POST /api/v1/devices/push-token` on jolt-server accepts
  `{ "transport": "relay", "platform": …, "relayToken": …, "payloadKey": …, "keyId": … }`
  besides the existing direct APNs shape.

The apps only register with relay hosts on a built-in allow-list, so a
self-hosted server cannot redirect device tokens to an arbitrary relay.
`payloadKey` is kept in the iOS keychain, readable by the Notification Service
Extension, or in Android Keystore-backed encrypted storage.

## Clarifications

Section 9 of the spec settles what the first implementation round left open.
It is part of v1 and wins over anything earlier in the spec it contradicts.
In short:

| | Clarification |
| --- | --- |
| C1 | The relay URL is a base URL, possibly with a path prefix; clients resolve `v1/…` against it with a trailing `/`. |
| C2 | jolt-server registers before it advertises `transport: "relay"`, and on `404 unknown_server` registers once and retries once. |
| C3 | Whole-request errors from `/v1/send` map to `rejected` (`401`, `413`, `422`, `403 server_blocked`) or `transient` (`429`, `5xx`, network). |
| C4 | jolt-server sends `ttlSeconds: 300` and the poke or test id as `collapseId`; FCM messages carry no `collapse_key`. |
| C5 | Unregistering is `POST /v1/devices/unregister` with the token in the body. |
| C6 | After `unregistered`, jolt-server disables the device and refuses the same `relayToken` with `410 relay_token_revoked`; the app registers again. |
| C7 | An app that replaces a registration removes the old one from both jolt-server and the relay. |
| C8 | Every new `relayToken` comes with a new `payloadKey`; the app keeps the previous key for 24 hours. |
| C9 | With a relay registration, the app drops pokes and tests without `enc`; decrypted content always wins over the relay's fallback text. |
| C10 | On FCM, an undecryptable message gets a generic notification and fires nothing. |
| C11 | App Attest values are standard base64 with padding; the challenge goes into the client data verbatim; Play Integrity's `requestHash` is base64url of SHA-256(client data). |
| C12 | jolt-server lists a relay registration by the last 8 characters of its `relayToken`. |
| C13 | `serverId` is required inside relay envelopes. |
| C14 | `ios` goes only with `apns`, `android` only with `fcm`. |
| C15 | A serialized envelope is at most 3 072 bytes. |
| C16 | The relay's extra error codes are defined in `openapi/relay-v1.yaml`. |
| C17 | Registering without `name` or `publicUrl` clears the stored value. |
| C18 | An app treats an unknown `transport` as an error and keeps its registration. |
| C19 | jolt-server's `TestPushStatus.pushTransport` is authoritative. |
| C20 | Android acks an FCM data message with `path: "background"`. |
