# Jolt push relay — protocol v1

This document is the shared contract between three codebases:

- **jolt-relay**: the relay service. It holds the APNs key (and later the FCM
  service account) for the official Jolt app builds.
- **jolt-server**: a self-hosted Jolt server. It sends pushes through the relay.
- **jolt-ios** and **jolt-android**: the apps. They register with the relay and
  decrypt pushes.

`openapi/relay-v1.yaml` in this repository becomes the canonical HTTP contract
once it exists. It must agree with this document. The JSON files in
`spec/vectors/` are normative: every implementation tests itself against them.

## 1. Goals

- A self-hosted jolt-server can push to the official app builds without any
  Apple or Google credentials.
- The relay never sees poke content. It sees which server sent a message, to
  which registration, what kind of message it is (`poke` or `test`), its size
  and when it was sent.
- A self-hosted server never sees the raw APNs or FCM token.
- A leaked `relayToken` is useless to any server other than the one it was
  issued for.
- The protocol is platform-neutral from day one. Android (FCM) is a second
  provider, not a protocol change.

## 2. Identifiers

| Name | Format | Who creates it |
|---|---|---|
| `serverId` | `srv_` + lowercase RFC 4648 base32, no padding, of the first 16 bytes of SHA-256(raw 32-byte Ed25519 public key). 30 characters in total. | Derived by both sides from the server's public key (see `vectors/server-id.json`). |
| `relayToken` | `rt_` + base64url, no padding, of 32 random bytes | The relay, at device registration. The relay stores only SHA-256(relayToken). |
| `payloadKey` | 32 random bytes, sent as base64url | The app, once per (device, server) registration. |
| `kid` | base64url of the first 8 bytes of SHA-256(payloadKey) | Derived. |

## 3. Server identity and authentication

- On first use, jolt-server generates an Ed25519 key pair and persists it.
- Every request from a server to the relay carries
  `Authorization: Bearer <JWT>`:
  - JWT header: `{"alg":"EdDSA","typ":"JWT","kid":"<serverId>"}`
  - JWT claims: `{"iss":"<serverId>","aud":"jolt-relay","iat":<now>,"exp":<now + at most 300>}`
- The relay:
  - rejects tokens with `exp - iat > 300`;
  - allows 60 seconds of clock skew;
  - verifies the signature against the stored public key for `iss`.

### `POST /v1/servers`: register or update a server

The JWT is signed by the key being registered, as proof of possession. The
relay derives `serverId` from `publicKey` and requires it to equal `iss`.

Request:

```json
{
  "publicKey": "<base64url raw 32 bytes>",
  "name": "optional, max 80 chars",
  "publicUrl": "optional https URL",
  "version": "jolt-server version, optional"
}
```

`name` and `publicUrl` are opt-in on the server side. `version` is always sent.

Response `200` (already known) or `201` (new):

```json
{
  "serverId": "srv_…",
  "status": "active",
  "limits": { "perRegistrationPerDay": 500, "perServerPerDay": 20000 }
}
```

- Registration is automatic.
- A blocked server gets `403 {"error":"server_blocked"}` on every endpoint.
- Re-registering is idempotent. It updates `name`, `publicUrl`, `version` and
  `lastSeenAt`.

## 4. Device registration (app → relay)

### `GET /v1/challenge`

Response: `{"challenge":"<base64url 32 bytes>","expiresAt":"<ISO-8601>"}`. The
challenge is single-use and expires after 5 minutes. It is used for attestation.

### `POST /v1/devices`

Request:

```json
{
  "platform": "ios",
  "provider": "apns",
  "token": "<APNs hex token | FCM registration token>",
  "environment": "production",
  "appId": "cz.peelco.jolt",
  "serverId": "srv_…",
  "attestation": {
    "type": "apple-app-attest",
    "challenge": "<from /v1/challenge>",
    "keyId": "<App Attest key id, base64>",
    "attestationObject": "<base64, only on first use of keyId>",
    "assertion": "<base64, on later registrations>"
  }
}
```

Field rules:

- `platform`: `ios` | `android`.
- `provider`: `apns` | `fcm`.
- `environment`: `production` | `sandbox`. Required for `apns`, ignored for
  `fcm`.
- `appId`: a bundle ID or Android package. It must be on the relay's allow-list.
- `attestation` on Android is `{"type":"play-integrity","challenge":"…","token":"<integrity token>"}`.

For App Attest, the client data hash is SHA-256 of the UTF-8 string
`jolt-relay-v1|<challenge>|<token>|<serverId>`.

The relay's `ATTESTATION_MODE` decides how attestation is checked:

- `off`: not checked.
- `log` (the default until launch): checked, the outcome is recorded, and the
  registration is never refused.
- `enforce`: a missing or invalid attestation gets `403 {"error":"attestation_failed"}`.

Response `201`: `{"relayToken":"rt_…"}`.

- Registering the same (provider token, serverId) again returns a new
  `relayToken` and revokes the old one.
- Unknown `serverId` → `404 {"error":"unknown_server"}`.
- Blocked server → `403 {"error":"server_blocked"}`.

### `POST /v1/devices/unregister`

Request: `{"relayToken":"rt_…"}`. Revokes the registration. Possession of the
token is the authorization. Returns `204` even when the token is unknown.

The token travels in the body rather than the path so that it stays out of
access logs. This replaces the `DELETE /v1/devices/{relayToken}` of the first
draft (see C5).

## 5. Sending (server → relay)

### `POST /v1/send`

Server JWT required. At most 100 messages per request.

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

- `kind`: `poke` | `test`.
- `ttlSeconds`: default 3600, maximum 86400.

Response `200`: one result per message, in the same order.

```json
{ "results": [ { "relayToken": "rt_…", "status": "ok" } ] }
```

| `status` | Meaning | jolt-server maps it to |
|---|---|---|
| `ok` | The provider accepted the message. | ok |
| `unregistered` | The provider token is gone, the registration is revoked or unknown, **or the registration belongs to another server**. These cases are deliberately indistinguishable. | `unregistered` |
| `rate_limited` | A per-registration or per-server limit was hit. | `transient` |
| `transient` | Network error, provider 429 or 5xx. | `transient` |
| `rejected` | Malformed envelope, oversized payload, or provider rejected for another reason. | `rejected` |

Whole-request errors:

- `401` bad or expired JWT
- `403 server_blocked`
- `404 unknown_server`: the server should re-run `POST /v1/servers`
- `413` / `422`

### What the relay sends to providers

**APNs** gets two pushes per message, mirroring jolt-server's direct sender.

1. An alert push (`apns-push-type: alert`, priority 10, `apns-collapse-id` =
   `collapseId` if given):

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
   `test`.
2. A silent push (`apns-push-type: background`, priority 5):

   ```json
   { "aps": { "content-available": 1 }, "type": "poke", "srv": "srv_…", "enc": { … } }
   ```

   It is skipped when the alert came back unregistered.

**FCM** (HTTP v1) gets one high-priority data message:

```json
{
  "message": {
    "token": "…",
    "android": { "priority": "high", "ttl": "3600s" },
    "data": { "type": "poke", "srv": "srv_…", "enc": "<envelope as a JSON string>" }
  }
}
```

The Android app decrypts the message, shows the notification itself and fires
the stimulus.

## 6. Payload envelope v1

```json
{ "v": 1, "kid": "<base64url 8 bytes>", "n": "<base64url 12-byte nonce>", "ct": "<base64url ciphertext || 16-byte GCM tag>" }
```

- Algorithm: AES-256-GCM with the registration's `payloadKey`.
- Nonce: 12 random bytes, fresh for every envelope.
- AAD: UTF-8 bytes of `jolt-push-v1|<serverId>|<kind>`. This binds the
  ciphertext to the server and the message kind.
- Plaintext: UTF-8 JSON, the same object jolt-server puts in a direct APNs push
  minus `aps`:
  - `{"type":"poke","poke":{…PokePushPayload…}}`
  - `{"type":"test","test":{…TestPushPayload…}}`

  Both payloads now also carry `serverId`.

The receiver:

1. looks up `payloadKey` for `srv` (and `kid`);
2. decrypts with AAD built from `srv` and `type`;
3. checks that the decrypted `type` equals the outer `type`;
4. checks that `serverId` inside the plaintext equals `srv`.

If any step fails, it drops the message. An alert push then still shows the
localized fallback text.

Base64url everywhere means RFC 4648 §5 without padding.

Test vectors are in `spec/vectors/envelope-v1.json` (two positive cases, two
negative cases) and `spec/vectors/server-id.json`.

## 7. jolt-server ↔ app additions (in jolt-server's `openapi/jolt-v1.yaml`)

### `GET /api/v1/push/config` (authenticated)

```json
{
  "transport": "relay",
  "apnsEnvironment": "production",
  "relay": { "url": "https://relay.example/", "serverId": "srv_…" }
}
```

- `transport` is `apns` | `relay` | `none`.
- `apnsEnvironment` is present only for `apns`.
- `relay` is present only for `relay`.

Meanings:

- `apns`: the server has its own APNs credentials. The app uses the existing
  direct registration.
- `relay`: the app registers with the relay.
- `none`: push is not configured. The app registers nothing.

### `POST /api/v1/devices/push-token`

The body is now one of two shapes:

- The existing `{ "token": "…", "platform": "ios" }`. Missing `transport` means
  `apns`, so old app builds keep working.
- `{ "transport": "relay", "platform": "ios", "relayToken": "rt_…", "payloadKey": "<base64url 32 bytes>", "keyId": "<kid>" }`.
  `platform` is `ios` | `android`.

### `DELETE /api/v1/devices/push-token`

Accepts `{ "token": "…" }` or `{ "relayToken": "…" }`.

## 8. Trust rules in the apps

- The apps only register with relay hosts on a built-in allow-list. A
  self-hosted server cannot redirect device tokens to an arbitrary relay.
- `payloadKey` is stored in the keychain (iOS: accessible after first unlock,
  in a shared access group so the Notification Service Extension can read it)
  or in the Android Keystore-backed encrypted storage.

## 9. Clarifications (2026-10-09)

The first implementation round in all four repositories turned up these gaps.
They are part of v1 and take precedence over anything above that they
contradict.

**C1. `relay.url`.** This is the relay's base URL. It may include a path
prefix, and a trailing slash is optional. Clients make sure it ends in `/`
and resolve `v1/…` against it.

**C2. When a server registers.** A jolt-server registers with the relay lazily,
and always before it answers `GET /push/config` with `transport: "relay"`. That
way a device registration never meets `unknown_server`. On `404 unknown_server`
from `/v1/send`, the server registers again once and retries once.

**C3. Whole-request errors from `/v1/send`, as jolt-server maps them.** These
apply to every message in the request:

| Relay response | Mapped to |
|---|---|
| `401`, `413`, `422`, `403 server_blocked` | `rejected` |
| `429`, `5xx`, network errors | `transient` |
| `404 unknown_server` | re-register once and retry (C2) |

**C4. TTL and collapse.** jolt-server sends `ttlSeconds: 300` for pokes and
tests, because a stimulus arriving late is worse than one that never arrives.
It sends `collapseId` = `pokeID` / `testID`. FCM messages carry no
`collapse_key`.

**C5. Unregistering.** `POST /v1/devices/unregister` with the token in the body
(section 4). There is no `DELETE /v1/devices/{relayToken}`.

**C6. Recovering from a revoked registration.**
- When the relay answers `unregistered` for a `relayToken`, jolt-server
  disables that device row.
- If an app later posts the same `relayToken` to `POST /devices/push-token`,
  jolt-server answers `410 {"error":"relay_token_revoked"}` and does **not**
  re-enable the row.
- On that `410`, the app discards the `relayToken` and its `payloadKey`,
  registers with the relay again, and posts the new token.

Apps also register with the relay again whenever the provider token, the
server, or the relay URL changes.

**C7. No stale registrations.** Whenever an app replaces a registration, it
removes the old one on both sides: `DELETE /devices/push-token` on jolt-server
with the old `token` / `relayToken`, and `/v1/devices/unregister` on the relay.
"Replacing" covers:
- switching transport for a server (`apns` ↔ `relay`);
- getting a new `relayToken`;
- switching server.

Otherwise the phone gets every poke twice.

**C8. Key rotation.** Every new `relayToken` comes with a freshly generated
`payloadKey`. The receiving app keeps the immediately previous key, selected by
`kid`, for 24 hours, so pushes already in flight still decrypt.

**C9. No plaintext over a relay registration.** While an app holds a relay
registration for its current server, it drops any `poke` or `test` push that
has no `enc`. Decrypted content always overrides anything the relay put outside
the envelope. The alert text the relay builds is only a fallback. Direct APNs
registrations are unaffected.

**C10. FCM fallback.** FCM has no system-rendered alert. When decryption fails,
the Android app shows a localized generic notification itself and fires
nothing.

**C11. Attestation encodings.**
- App Attest `keyId`, `attestationObject` and `assertion` are standard base64
  with padding, not base64url.
- Client data is the UTF-8 string
  `jolt-relay-v1|<challenge>|<token>|<serverId>`, where `<challenge>` is the
  exact base64url string returned by `/v1/challenge`.
- Play Integrity (standard request): `requestHash` = base64url(SHA-256(client
  data)). The relay also accepts base64 and hex encodings of that digest, and
  accepts it as a classic `nonce`.

**C12. Device listing.** For a relay registration, `tokenSuffix` in jolt-server's
`GET /devices` is the last 8 characters of the `relayToken`.
`Device.platform` includes `android`.

**C13. `serverId` in payloads.** It is required inside relay envelopes. It may
be absent in direct-APNs payloads.

**C14. Platform and provider.** The relay only accepts `ios` with `apns` and
`android` with `fcm`.

**C15. Size.** A serialized `envelope` is at most 3072 bytes. Anything larger
gets `rejected`.

**C16. Additional relay error codes.** These are defined in
`openapi/relay-v1.yaml`:
- `400 invalid_json`
- `422 invalid_request`
- `403 app_not_allowed`
- `403 registration_closed`
- `503 provider_unavailable`
- `413 too_many_messages`
- `413 payload_too_large`

**C17. Opt-in is revocable.** When a server registers again without `name` or
`publicUrl`, the relay clears the stored value.

**C18. Unknown `transport`.** An app that gets an unknown `transport` from
`/push/config` treats it as an error and keeps its current registration.

**C19. Test status.** `TestPushStatus.pushTransport` is authoritative.
`apnsConfigured` stays only for old app builds and is `true` whenever push is
deliverable at all, relay included.

**C20. Ack path on Android.** An FCM data message is acked with
`path: "background"`.

**C21. Back-off on app endpoints.** `GET /v1/challenge`, `POST /v1/devices`
and `POST /v1/devices/unregister` are rate limited per client address. Over the
limit they return `429 {"error":"rate_limited"}` with a `Retry-After` header in
seconds. Apps wait at least that long before trying again, and keep their
current registration in the meantime.

**C22. No attestation on Android.** Jolt does not require Google Play
installs: the Android app is also distributed outside Google Play, for example
as a GitHub release APK. Android registrations therefore carry no
`attestation`, and the relay never asks Google to verify one, in any
`ATTESTATION_MODE`. Rate limits (C21 and section 5) are the abuse control for
Android. This supersedes the Play Integrity parts of section 4 and C11. App
Attest on iOS is unchanged.

**C23. Fresh pushes only.** An app refuses a relayed `poke` or `test` whose
sealed `sentAt` is missing, more than 300 seconds old, or more than 60 seconds
ahead of the phone's clock. The relay can store and forward a push again; only
this check stops it from replaying yesterday's poke. It applies to the opened
payload, never to anything the relay adds outside the envelope.

**C24. A relay token lives until the relay revokes it.** An app that stops
using a relay registration (the server switched transport, the user signed out
or changed server, the token was replaced) keeps the relay token as pending
until `POST /v1/devices/unregister` answers 2xx. It retries after the C21 wait,
or after a minute when the relay was unreachable, and again at launch and with
every registration. While any token is pending, the app treats incoming pushes
as relayed: a plaintext poke is refused, since the relay could still push with
that token. Signing out still deletes the server's row and the payload key at
once; only the relay token waits.

**C25. A relay off the allow-list changes nothing.** When `/push/config` names
a relay host that is not on the app's built-in allow-list (section 8), the app
treats it like C18: an error, shown in the app, and the current registration
stays as it is. It neither registers with that relay nor retires a
registration that works.
