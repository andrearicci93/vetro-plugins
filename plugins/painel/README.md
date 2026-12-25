# TV Panel

**Support the project:** if this Shard is useful to you, you can support its author at https://ko-fi.com/L5S82BTAEM

A remote-friendly panel, on the TV screen, for four Shards of this catalog: **Notification Center**, **News**,
**Desporto** (`match-alerts`) and **EPG alerts**. It has no alerts of its own: it shows and changes what those Shards
already offer. Portuguese and English (the first run follows the TV or browser language).

## What you can do

| Screen | What it does | Needs |
|---|---|---|
| Home | Lists the supported Shards you have installed, with their state | - |
| News | Sources, hidden topics, frequency, weather forms and times, test notices | News |
| Sport | Follow 1 to 3 clubs, competitions, alert types, look and test | Desporto |
| TV Guide | Reminders, favourite channels, alert window | EPG alerts |
| Queue, Quiet | Notice queue and Do not disturb | Notification Center |
| Settings | Language; Notification Center settings and senders | Notification Center |

A Shard that is not installed is not shown. Without Notification Center the Queue and Quiet entries are hidden and
the Home screen says why. A setting that the installed version of a Shard does not have is not shown. Per-notice
look, sound and volume need Notification Center 0.36.0 or later. The TV Guide screen uses Europe/Lisbon time, as
EPG alerts does.

## Opening it

- On the TV: the [Companion TV](https://github.com/mclaudiopt/companion-tv) app, a small loader that runs the script
  this Shard serves at `/plugins/painel/api/boot.js`.
- From a computer or phone on the same network: `http://<tv-address>:8099/plugins/painel/api/ui`.

## Network and permissions

No permissions (`permissions: []`), no `exec`, no downloaded code.

- The Shard talks only to Vetro on the same TV (`127.0.0.1:8099`).
- The page loads club crests from `a.espncdn.com` (the Sport screen only).

## How the page talks to the Shard

Vetro serves a Shard page sandboxed, so the page cannot call the API of other Shards. The page asks this Shard
(`api/px`), and the Shard calls Vetro from the TV. **This is a proxy, so it is restricted:**

- only a fixed list of paths is accepted, with validated values; nothing else reaches Vetro;
- it can switch on or off only News, Desporto and EPG alerts, and the plugin list it returns contains only the four
  Shards above;
- every request, reads included, must come from the `ui` page (a random nonce written into its HTML) or from the app
  (the `X-Painel` header, which a `<script>` tag on another site cannot send);
- changes also need a nonce.

Anyone on your local network who can open the Vetro port can open this panel and change the settings listed below.
It was not tried with Vetro pairing switched on.

## What it changes and stores

It changes settings of the other Shards only when you select them: News sources, topics, frequency, weather and
civil protection; Desporto clubs, competitions and alerts; EPG reminders, channel pack and alert window;
Notification Center settings, sender rules, sender on/off and Do not disturb. It also sends their test notices and
sample sounds.

It stores one thing: your favourite TV channels, in its own `ctx.config`. The language choice is kept by the browser.
No data is collected or sent anywhere.
