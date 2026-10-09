---
title: Attestation
description: How Jolt Relay checks that a device registration comes from a genuine app on a real device, with Apple App Attest and Google Play Integrity, and how to move from log to enforce.
---

Anyone can call `POST /v1/devices`. Attestation lets the relay tell a
registration from a genuine copy of the app on a real phone apart from one
made up by a script, which matters because every registration is something a
server can push to. iOS registrations carry an Apple App Attest attestation,
Android registrations a Google Play Integrity token.

## Modes

`ATTESTATION_MODE` decides what the relay does with the result:

| Mode      | Checks | Records the outcome | Refuses a registration                          |
| --------- | ------ | ------------------- | ----------------------------------------------- |
| `off`     | No     | As `skipped`        | Never                                           |
| `log`     | Yes    | Yes                 | Never. **The default.**                         |
| `enforce` | Yes    | Yes                 | When the outcome is `failed` or `missing`, with `403 attestation_failed` |

`log` is the default while the apps roll out attestation support. The plan is
to switch the official relay to `enforce` before the public launch.

## Outcomes

Every device records the outcome of its latest registration:

| Outcome      | Meaning                                                                                                    | Refused in `enforce` |
| ------------ | ---------------------------------------------------------------------------------------------------------- | -------------------- |
| `verified`   | The attestation checked out.                                                                               | No                   |
| `failed`     | It was present but wrong: a bad or reused challenge, a signature or certificate that does not verify, a verdict that does not pass. | Yes |
| `missing`    | The registration carried no attestation at all.                                                            | Yes                  |
| `unverified` | The relay could not check it: no Apple team ID configured, no Play Integrity service account, or Google unreachable. | **No**   |
| `skipped`    | `ATTESTATION_MODE` is `off`.                                                                               | No                   |

`unverified` is never a reason to refuse a registration, even in `enforce`:
it says something about the relay's configuration or Google's availability,
not about the device. With `failed` and `unverified` the relay also records a
short reason, which never contains the token.

## Challenges

Both kinds of attestation are bound to a fresh challenge:

1. The app calls `GET /v1/challenge` and gets
   `{"challenge":"…","expiresAt":"…"}`. The challenge is 32 bytes as
   base64url, valid for five minutes, and single-use.
2. The app builds the **client data**, the UTF-8 string

   ```text
   jolt-relay-v1|<challenge>|<token>|<serverId>
   ```

   where `<challenge>` is the exact base64url string the relay returned,
   `<token>` is the APNs or FCM token it is registering and `<serverId>`
   the server it is registering for. That ties the attestation to this
   challenge, this token and this server; it cannot be replayed for another.
3. The app sends the attestation with `POST /v1/devices`.

Challenges are stateless until used: the relay signs them with a key derived
from `BETTER_AUTH_SECRET`, so issuing one writes nothing. Using one records
it, which makes it single-use. Changing `BETTER_AUTH_SECRET` invalidates
challenges issued in the last five minutes.

## App Attest

```json
{
  "type": "apple-app-attest",
  "challenge": "…",
  "keyId": "<App Attest key id>",
  "attestationObject": "<only on first use of keyId>",
  "assertion": "<on later registrations>"
}
```

All three are standard base64 with padding, not base64url (protocol C11).
The relay also accepts them unpadded, and stores the key under its padded
form, so a key attested once is found however the app spells it later.

- **First use of a key.** The app generates an App Attest key and attests it
  with `SHA-256(client data)` as the client data hash. The relay verifies the
  attestation object: the certificate chain up to the Apple App Attestation
  Root CA, which the relay pins, the nonce, the App ID
  (`<team id>.<bundle id>`), the key ID and the counter. It then stores the
  key's public key.
- **Later registrations.** The app sends an assertion over the same kind of
  client data instead. The relay verifies its signature with the stored key
  and requires the counter to be higher than last time, so a captured
  assertion cannot be replayed. A key is only accepted for the app it was
  attested for.
- **Development keys.** A key from the development App Attest environment
  belongs to a debug build. The relay refuses one that comes with a
  `production` APNs token, because a debug build cannot have one.

The relay needs the Apple team ID to check the App ID: `APP_ATTEST_TEAM_ID`,
or `APNS_TEAM_ID` when that is unset. Without either, App Attest outcomes are
`unverified`. See [APNs](/jolt-relay/operations/apns/#app-attest).

## Play Integrity

```json
{ "type": "play-integrity", "challenge": "…", "token": "<integrity token>" }
```

- The app requests an integrity token with the **request hash** (standard
  requests) or **nonce** (classic requests) set to `SHA-256(client data)`,
  encoded as base64url (protocol C11). Standard base64 and hex are accepted as
  well.
- The relay has Google decode the token and checks that:
  - it was requested by the package being registered, with the expected
    hash, within the last ten minutes;
  - the app verdict is `PLAY_RECOGNIZED`, for the same package, and, if
    `PLAY_INTEGRITY_CERT_SHA256` is set, signed with one of those
    certificates;
  - the device verdict includes `MEETS_DEVICE_INTEGRITY` or
    `MEETS_STRONG_INTEGRITY`.

The relay needs a service account with access to the Play Integrity API:
`PLAY_INTEGRITY_SERVICE_ACCOUNT`, or `FCM_SERVICE_ACCOUNT` when that is unset.
Without one, or when Google cannot be reached, the outcome is `unverified`.
See [FCM](/jolt-relay/operations/fcm/#play-integrity).

## Moving to `enforce`

1. Run in `log` with attestation configured for both platforms, so outcomes
   are `verified` or `failed` rather than `unverified`.
2. Watch **Admin → Devices**. It shows how many devices are `verified`,
   `failed`, `missing` and `unverified` per platform, and the recent failures
   with their reason and the last characters of the token. See
   [Admin UI](/jolt-relay/operations/admin/#devices).
3. Look into every failure reason that keeps coming up. A wrong team ID, a
   missing App Attest capability, or an unconverted certificate digest makes
   every registration fail, and in `enforce` that would stop all of them.
4. Make sure the app versions people actually use send an attestation. Under
   `enforce`, an app that sends none gets `403 attestation_failed`.
5. Set `ATTESTATION_MODE=enforce` and recreate the containers.

Switching back to `log` takes effect on the next registration. Devices that
are already registered keep working in every mode: attestation is only
checked when a device registers, not when a server sends to it.
