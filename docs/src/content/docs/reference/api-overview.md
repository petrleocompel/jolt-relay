---
title: API overview
description: Endpoints, server authentication, error codes and per-message statuses of the Jolt Relay API.
---

The API is defined by an OpenAPI 3 document,
[`openapi/relay-v1.yaml`](https://github.com/petrleocompel/jolt-relay/blob/main/openapi/relay-v1.yaml).
The [API endpoints](/jolt-relay/reference/api/) section of this site is
generated from it, with one page per operation. The wire format follows
[protocol v1](/jolt-relay/reference/protocol/).

Every relay also serves the spec it was built with at `/openapi.yaml`, for
example `https://relay.example/openapi.yaml`. It is bundled at build time, so
it always matches the running version, and it is served with
`Access-Control-Allow-Origin: *` so hosted tools can fetch it directly.

## Base URL

A relay's URL is its base URL. It may include a path prefix, and a trailing
slash is optional: clients make sure it ends in `/` and resolve `v1/…`
against it (protocol C1). `https://relay.example` and
`https://relay.example/jolt/` are both valid; the paths below are relative to
that base.

## Endpoints

| Method   | Path                         | Called by  | Authentication            | Purpose                                     |
| -------- | ---------------------------- | ---------- | ------------------------- | ------------------------------------------- |
| `POST`   | `/v1/servers`                | jolt-server | Server JWT, signed by the key being registered | Register or update a server; returns its limits |
| `POST`   | `/v1/send`                   | jolt-server | Server JWT               | Send up to 100 messages                     |
| `GET`    | `/v1/challenge`              | app        | none                      | A single-use attestation challenge          |
| `POST`   | `/v1/devices`                | app        | attestation               | Register a device for one server; returns a `relayToken` |
| `POST`   | `/v1/devices/unregister`     | app        | possession of the token   | Revoke a registration (token in the body); always `204` |
| `GET`    | `/healthz`                   | monitoring | none                      | `{"status":"ok","db":"up"}`, or `503` with `{"status":"degraded","db":"down"}` |
| `GET`    | `/openapi.yaml`              | anyone     | none                      | The OpenAPI document for this build         |

The admin UI lives at `/admin`, with Better Auth's own endpoints at
`/api/auth/*`. Neither is part of the public API.

## Server authentication

Every request from a server carries a JWT that the server signs with its
Ed25519 private key:

```http
Authorization: Bearer <JWT>
```

The JWT header and claims are:

```json
{ "alg": "EdDSA", "typ": "JWT", "kid": "<serverId>" }
```

```json
{ "iss": "<serverId>", "aud": "jolt-relay", "iat": 1760000000, "exp": 1760000300 }
```

The relay:

- requires `alg` to be `EdDSA`, and `kid`, when present, to equal `iss`;
- looks up the public key stored for `iss` and verifies the signature
  against it;
- requires `aud` to be `jolt-relay`, and both `iat` and `exp` to be present;
- refuses a token whose lifetime, `exp - iat`, is more than 300 seconds;
- allows 60 seconds of clock skew for `exp`, and refuses an `iat` more than
  60 seconds in the future.

A server should mint a fresh token for each request, or reuse one for at most
a few minutes. A server whose clock is off by more than a minute gets `401`.

On `POST /v1/servers` the relay has no key on record yet. There, the JWT must
be signed by the key in the request body, and `iss` must equal the `serverId`
derived from that key. That proves the server holds the private key.

The order of checks is: a token that is not a server JWT gets `401`; a
`serverId` the relay does not know gets `404 unknown_server`, and the server
should register again; a bad signature, audience or lifetime gets `401`; and
only after all of that does a blocked server learn it is blocked, with
`403 server_blocked`.

## Errors

A request that fails as a whole gets a JSON body with a stable code and a
human-readable message:

```json
{ "error": "server_blocked", "message": "This server is blocked by the relay operator." }
```

Branch on `error`. The `message` is for logs and may change between releases.

| Code                   | Status | When                                                                                       |
| ---------------------- | ------ | ------------------------------------------------------------------------------------------ |
| `invalid_json`         | `400`  | The body is not valid JSON.                                                                |
| `unauthorized`         | `401`  | Missing, malformed, expired or wrongly signed server JWT.                                  |
| `server_blocked`       | `403`  | The relay operator blocked this server. Also returned to a device registering for it.      |
| `registration_closed`  | `403`  | `POST /v1/servers` from a server the relay has never seen, while registration is closed.   |
| `app_not_allowed`      | `403`  | `POST /v1/devices` for an `appId` that is not on the relay's allow-list.                   |
| `attestation_failed`   | `403`  | `POST /v1/devices` with a missing or invalid attestation, only when attestation is enforced. |
| `unknown_server`       | `404`  | The `serverId` is not registered. A server should call `POST /v1/servers` again.           |
| `too_many_messages`    | `413`  | More than 100 messages in one `POST /v1/send`.                                             |
| `payload_too_large`    | `413`  | The request body is over the size limit (1 MiB for `/v1/send`, 64 KiB elsewhere).          |
| `invalid_request`      | `422`  | The body does not match the schema. The message names the first offending field.          |
| `rate_limited`         | `429`  | Too many calls from one address to `GET /v1/challenge`, `POST /v1/devices` or `POST /v1/devices/unregister`. `Retry-After` says how many seconds to wait. See [Fair use](/jolt-relay/guides/fair-use/#per-address-limits). |
| `provider_unavailable` | `503`  | `POST /v1/devices` for a provider this relay has no credentials for.                       |

An unexpected failure on the relay's side is `500 internal_error`.

## Per-message statuses

`POST /v1/send` answers `200` when the request as a whole was acceptable, with
one result per message in the same order as the request:

```json
{
  "results": [
    { "relayToken": "rt_…", "status": "ok" },
    { "relayToken": "rt_…", "status": "unregistered" }
  ]
}
```

| `status`       | Meaning                                                                                                   | What jolt-server does                    |
| -------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `ok`           | Apple or Google accepted the message. It does not mean the phone received it.                             | Nothing more.                            |
| `unregistered` | The provider token is gone, the registration is revoked or unknown, **or it belongs to another server**. These cases are deliberately indistinguishable. | Disables the device; the app registers again (C6). |
| `rate_limited` | A burst bucket or a daily limit was used up. See [Fair use](/jolt-relay/guides/fair-use/).                | Treats it as `transient`.                |
| `transient`    | A network error, a provider `429` or `5xx`, or the provider is temporarily not configured.                | May retry later.                         |
| `rejected`     | The message or envelope is malformed or too large, or the provider refused it for another reason.         | Records the failure; does not retry.     |

Limits and envelope checks apply per message, so one bad message does not
fail the batch. The provider's own reason, such as APNs `BadDeviceToken`, is
never returned to the server. It is logged on the relay.

## Whole-request errors, as jolt-server handles them

When `POST /v1/send` fails as a whole, every message in it shares the outcome
(protocol C3):

| Relay response                              | jolt-server records each message as      |
| ------------------------------------------- | ---------------------------------------- |
| `401`, `413`, `422`, `403 server_blocked`   | `rejected`                               |
| `429`, `5xx`, a network error               | `transient`                              |
| `404 unknown_server`                        | registers again once and retries once    |

A jolt-server registers with the relay lazily, and always before it tells an
app to use the relay, so a device registration never meets `unknown_server`
(C2). It sends `ttlSeconds: 300` and the poke or test id as `collapseId`
(C4): a stimulus that arrives late is worse than one that never arrives.

## Conventions

- Base64url everywhere means RFC 4648 §5 without padding.
- Timestamps are ISO 8601 strings.
- `serverId` is `srv_` followed by 26 lowercase base32 characters;
  `relayToken` is `rt_` followed by 43 base64url characters. See
  [Protocol](/jolt-relay/reference/protocol/#identifiers).
- Responses carry `Cache-Control: no-store`.
