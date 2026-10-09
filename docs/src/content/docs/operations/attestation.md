---
title: Attestation
description: How Jolt Relay checks that an iOS registration comes from a genuine app on a real device with Apple App Attest, why Android has no attestation, and how to move from log to enforce.
---

Anyone can call `POST /v1/devices`. Attestation lets the relay tell a
registration from a genuine copy of the app on a real phone apart from one
made up by a script, which matters because every registration is something a
server can push to. iOS registrations carry an Apple App Attest attestation.
Android registrations carry none; see [Android](#android) below.

## Modes

`ATTESTATION_MODE` decides what the relay does with App Attest on iOS. It
has no effect on Android registrations, which are never refused for
attestation in any mode.

| Mode      | Checks | Records the outcome | Refuses a registration                          |
| --------- | ------ | ------------------- | ----------------------------------------------- |
| `off`     | No     | As `skipped`        | Never                                           |
| `log`     | Yes    | Yes                 | Never. **The default.**                         |
| `enforce` | Yes    | Yes                 | When the outcome is `failed` or `missing`, with `403 attestation_failed` |

`log` is the default while the apps roll out attestation support. The plan is
to switch the official relay to `enforce` before the public launch.

## Outcomes

Every iOS device records the outcome of its latest registration. Android
devices record none.

| Outcome      | Meaning                                                                                                    | Refused in `enforce` |
| ------------ | ---------------------------------------------------------------------------------------------------------- | -------------------- |
| `verified`   | The attestation checked out.                                                                               | No                   |
| `failed`     | It was present but wrong: a bad or reused challenge, or a signature or certificate that does not verify. | Yes |
| `missing`    | The registration carried no attestation at all.                                                            | Yes                  |
| `unverified` | The relay could not check it: no Apple team ID is configured.                                           | **No**               |
| `skipped`    | `ATTESTATION_MODE` is `off`.                                                                               | No                   |

`unverified` is never a reason to refuse a registration, even in `enforce`:
it says something about the relay's configuration, not about the device. With `failed` and `unverified` the relay also records a
short reason, which never contains the token.

## Challenges

App Attest is bound to a fresh challenge:

1. The app calls `GET /v1/challenge` and gets
   `{"challenge":"…","expiresAt":"…"}`. The challenge is 32 bytes as
   base64url, valid for five minutes, and single-use.
2. The app builds the **client data**, the UTF-8 string

   ```text
   jolt-relay-v1|<challenge>|<token>|<serverId>
   ```

   where `<challenge>` is the exact base64url string the relay returned,
   `<token>` is the APNs token it is registering and `<serverId>`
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
`unverified`. See [APNs](@BASE@/operations/apns/#app-attest).

## Android

Android registrations carry no attestation, and the relay never asks Google
to verify one, in any `ATTESTATION_MODE` (protocol C22). An Android
registration that includes an `attestation` is refused as
`422 invalid_request`.

The reason is distribution. Google's attestation, Play Integrity, vouches for
apps installed from Google Play. Jolt is also installed from outside it, for
example from an APK attached to a GitHub release, and Play Integrity would
fail every one of those installs. Requiring it would lock out exactly the
people who chose not to use Google's store.

What stands in for it on Android:

- **Per-address limits** on `GET /v1/challenge`, `POST /v1/devices` and
  `POST /v1/devices/unregister`, which answer `429 rate_limited` with
  `Retry-After` past the limit (C21). A script cannot mint registrations
  faster than the limits allow from one address.
- **Per-message limits** on sending: 500 a day per registration and 20 000
  per server, plus burst smoothing. A made-up registration is only worth
  what a server can push to it, and that is capped.
- **The server decides.** A registration is useless until a jolt-server
  sends to it, and only the server it was made for can.

See [Fair use](@BASE@/guides/fair-use/).

## Moving to `enforce`

1. Run in `log` with `APP_ATTEST_TEAM_ID` (or `APNS_TEAM_ID`) set, so iOS
   outcomes are `verified` or `failed` rather than `unverified`.
2. Watch **Admin → Devices**. It shows how many iOS devices are `verified`,
   `failed`, `missing` and `unverified`, and the recent failures with their
   reason and the last characters of the token. See
   [Admin UI](@BASE@/operations/admin/#devices).
3. Look into every failure reason that keeps coming up. A wrong team ID or a
   missing App Attest capability makes every registration fail, and in
   `enforce` that would stop all of them.
4. Make sure the iOS app versions people actually use send an attestation.
   Under `enforce`, an iOS app that sends none gets `403 attestation_failed`.
   Android is unaffected.
5. Set `ATTESTATION_MODE=enforce` and recreate the containers.

Switching back to `log` takes effect on the next registration. Devices that
are already registered keep working in every mode: attestation is only
checked when a device registers, not when a server sends to it.
