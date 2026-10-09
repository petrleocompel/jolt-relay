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

### `DELETE /v1/devices/{relayToken}`

Revokes the registration. Possession of the token is the authorization. Returns
`204` even when the token is unknown.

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
