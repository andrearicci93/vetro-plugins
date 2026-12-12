# HomeKit Remote for Vetro

Design proposal for [issue #68](https://github.com/andrearicci93/vetro-plugins/issues/68). The source preview is attached there. This draft asks for feedback on catalog packaging and dashboard authentication before adding a catalog entry.

## Compatibility

The working preview was tested on a 32-bit ARM Samsung TV with Vetro 0.7.5 and Tizen Node.js 20.18.1. Apple Home paired and all iPhone remote buttons worked in on-TV testing.

An ES5 entry point can check the runtime before loading any HomeKit dependencies. TVs on Node 4 or 12 should show a clear unsupported message without starting a service or executing a TV command. Node 20.18.1 is the preview minimum. A version check does not establish compatibility on other hardware.

The catalog checks all shipped JavaScript for ES5, so a guarded import alone cannot make the modern HomeKit bundle compliant. Would a reviewed, reproducible helper be acceptable, or should the catalog have an explicit policy for Shards that require a newer runtime?

## Pairing without a separate unlock key

Generate a unique setup PIN on the TV and persist it with the accessory identity. The signed-in dashboard should show the QR automatically while the accessory is advertising and unpaired. Stop serving the code after pairing and clear it from the UI.

The sandboxed Shard iframe does not carry the dashboard cookie. The proposed Vetro host capability would issue a short-lived Shard token only from a signed-in dashboard, bind it to that session and Shard, and recheck it on each QR request. An open dashboard, a local-TV bypass, or an ordinary iframe token would not grant QR access. Sign-out, expiry, and stopping the Shard should revoke access, and QR responses should use no-store caching.

## Validation and remaining work

The accompanying prototype checks cover the runtime gate, PIN generation and reuse, and the QR decision with simulated host authorization. They passed on Node 4.4.7, 12.4.0, and 20.18.1, and parse as ES5. Run them with node check.cjs from this directory.

Before proposing a catalog entry, agree on packaging and the Vetro host API, integrate and test the real signed-in QR flow, and test discovery, pairing, commands, and lifecycle on additional TVs. This draft adds no installable Shard or catalog changes.

## Accessory name

Use **Samsung TV** as the default name advertised to Apple Home and the iPhone remote. The installed preview v0.1.4 keeps the existing HomeKit identity and pairing when changing the name. Users can still set their own accessory name in Apple Home.
