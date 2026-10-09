---
title: FCM
description: Connect Jolt Relay to Firebase Cloud Messaging for Android delivery.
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
[Running a relay for a fork](@BASE@/self-hosting/forks/).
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

## No attestation on Android

Android registrations carry no attestation, so FCM is the only Google
service the relay talks to. Play Integrity would refuse every copy of Jolt
installed from outside Google Play; per-address and per-message rate limits
take its place. See [Attestation](@BASE@/operations/attestation/#android).
