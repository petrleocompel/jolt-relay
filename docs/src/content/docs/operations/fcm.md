---
title: FCM
description: Connect Jolt Relay to Firebase Cloud Messaging for Android delivery, and to the Play Integrity API for Android attestation.
---

The relay delivers to Android devices through the Firebase Cloud Messaging
(FCM) HTTP v1 API, authenticated with a Google service account. Each message
is one high-priority data message; the app decrypts it, shows the
notification itself and fires the stimulus.

FCM is optional. Without `FCM_SERVICE_ACCOUNT`, Android registrations get
`503 provider_unavailable` in every environment. There is no console stand-in
for FCM.

:::caution
FCM registration tokens belong to one Firebase project. The official relay
sends through the official app's project. A relay you run yourself can only
reach builds that use your own Firebase project; see
[Running a relay for a fork](/jolt-relay/self-hosting/forks/).
:::

## Set up Firebase

1. Create a project in the [Firebase console](https://console.firebase.google.com/),
   or use the one your Android app already uses, and add the Android app with
   its package name.
2. Make sure the **Firebase Cloud Messaging API** (the HTTP v1 API) is enabled
   for the project's Google Cloud project. In the Firebase console it is under
   **Project settings → Cloud Messaging**; it can also be enabled in the Google
   Cloud console under **APIs & Services**. The legacy API is not used.
3. Create a service account key. Either:
   - in **Project settings → Service accounts**, generate a new private key
     for the Firebase Admin SDK service account; or
   - in the Google Cloud console, create a dedicated service account with the
     role **Firebase Cloud Messaging API Admin**, and create a JSON key for
     it. A dedicated account with only that role is the narrower choice.
4. Download the JSON key file. Like any private key, keep it out of version
   control.

## Configure the relay

`FCM_SERVICE_ACCOUNT` takes the key file's JSON, either as is or base64
encoded. Base64 is easier to put on one line:

```bash
base64 -w0 service-account.json      # Linux
base64 -i service-account.json       # macOS
```

```dotenv
FCM_SERVICE_ACCOUNT=eyJ0eXBlIjoic2VydmljZV9hY2NvdW50Ii...
ALLOWED_APP_IDS=cz.peelco.jolt,com.example.jolt.android
```

- The relay sends through the project named by `project_id` in the key.
  Set `FCM_PROJECT_ID` only if the service account belongs to a different
  Google Cloud project from the Firebase project.
- A value that is neither service account JSON nor its base64 is an error
  naming the variable.
- `ALLOWED_APP_IDS` must include the Android package name, or registrations
  get `403 app_not_allowed`.

Recreate the containers to pick up the values:

```bash
docker compose up -d
```

## How outcomes map

| FCM answer                                      | Status         | Effect                                   |
| ----------------------------------------------- | -------------- | ---------------------------------------- |
| `2xx`                                           | `ok`           |                                          |
| `UNREGISTERED`, `SENDER_ID_MISMATCH`, or `404`  | `unregistered` | The device and its registrations are retired. |
| `QUOTA_EXCEEDED`, `UNAVAILABLE`, `INTERNAL`, `429`, `5xx`, network error | `transient` | Nothing; the server may retry. |
| anything else                                   | `rejected`     | Logged with FCM's error code.            |

`SENDER_ID_MISMATCH` means the token belongs to a different Firebase project,
which usually means a build from another project registered with this relay.

## Play Integrity

The relay can check that an Android registration comes from a genuine,
Play-recognized copy of your app on a device that passes integrity checks,
using the Play Integrity API.

1. In the [Play Console](https://play.google.com/console/), open the app's
   **App integrity** page and link a Google Cloud project to the Play
   Integrity API. The Firebase project's Cloud project is a natural choice.
2. In that Cloud project, enable the **Google Play Integrity API**.
3. Give the relay a service account in that project. By default it uses
   `FCM_SERVICE_ACCOUNT`; set `PLAY_INTEGRITY_SERVICE_ACCOUNT` (JSON or
   base64) to use a separate one.
4. Optionally pin the app signing certificate. In the Play Console under
   **App integrity → App signing**, copy the SHA-256 fingerprint of the app
   signing key. The relay compares it, as text, with the digests in the
   integrity verdict, which Google reports as URL-safe base64 rather than the
   colon-separated hex the Play Console shows. Convert it first:

   ```bash
   echo 'AB:CD:…:EF' | tr -d ':' | xxd -r -p | base64 | tr '+/' '-_' | tr -d '='
   ```

   ```dotenv
   PLAY_INTEGRITY_CERT_SHA256=<digest>[,<digest>…]
   ```

   Empty accepts any build that Play recognizes. If every Android
   registration fails with "app is signed with an unexpected certificate",
   in **Admin → Devices**, check this conversion first.

The relay sends the integrity token to Google's `decodeIntegrityToken`
endpoint and checks the verdict; see
[Attestation](/jolt-relay/operations/attestation/#play-integrity). Without a
service account, or while Google is unreachable, the outcome is
`unverified`, and the registration is never refused for it.
