# Purificador (air purifier)

A read-only live view of a Philips PureProtect 3200 air purifier on the TV, with air quality and filter notices.
It talks to the appliance over the local network (encrypted CoAP): no cloud, no account. No route writes to the appliance.

The page and the notices are in **Portuguese**.

<p align="center">
  <img src="../../docs/assets/purificador-preview.png" alt="The air quality card: good, moderate and bad, for PM2.5 and for allergens" width="700">
</p>

The card in its three levels (top: PM2.5, bottom: allergens; it rotates between the two). These are drawn from the
scene the Shard sends, with example values: they are not photos of a TV.

## Setup

1. Install and switch on **Notification Center** (notices are drawn by it; the page works without it).
2. Switch this Shard on, open its page and type the local IP address of the purifier. Only private
   addresses (10.x, 172.16-31.x, 192.168.x) are accepted. Give the purifier a fixed address on your router.

## What it shows and sends

- The page shows the current state (PM2.5, allergen index, temperature, humidity, filters) and every field the
  appliance reports, with how sure its meaning is.
- While an address is set it stays subscribed to the appliance and sends notices (source `purificador`) to
  Notification Center, judged at most once a minute:
  - PM2.5 above 35 ("fraca") or above 55 ("má"), and back under 12 ("boa"), only after two readings agree;
    repeated every 2 hours while the current reading is still above 35;
  - pre-filter or HEPA filter at 10% or less, on the first reading that shows it.
- The air notice is a small animated card in the top right corner (PM2.5 and allergen gauges).

Routes under `/plugins/purificador/api/`: `ui` (page), `state` (the full state reported by the appliance, device
identifiers included, readable by anything on your network that can reach Vetro), `card` (a short summary) and
`POST config` (`{"host": "..."}`).

## Network and permissions

No permissions (`permissions: []`), no `exec`, no downloaded code. It talks to two places only: the purifier
(UDP 5683, the address you typed) and Notification Center on the TV (`127.0.0.1:8099`).

## Tested

Samsung Q70C (Tizen 9), Vetro 0.7.9, with an AC3210/12. This exact bundle was not installed: the version installed on
that TV differs in the page texts and in the fixes made during review, which are covered by tests only. Other Philips models that speak the same CoAP protocol may
report different fields and have not been tried.

## Credits and licence

MIT, see [LICENSE](LICENSE). The protocol (message format and key derivation, including the fixed secret that every
appliance shares) is the one documented by [kongo09/aioairctrl](https://github.com/kongo09/aioairctrl) (MIT).
`coap.js` is a small ES5 implementation of the read part only, written for this Shard.

Philips is a trademark of its owner; this Shard is not affiliated with or endorsed by Philips.
