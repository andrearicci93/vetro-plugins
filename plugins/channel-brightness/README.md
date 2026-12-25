# Channel key brightness

CH+ and CH- on the remote make the panel brighter and darker (the TV's own Backlight setting, 0-50) instead of changing the channel.
A bar like Vetro's volume bar shows the new level on the TV for a moment; its place (or Off) is a setting.

## Setup

1. Switch the Shard on and open its **Brightness keys** tab.
2. Try **Darker** / **Brighter**. If they do nothing, this TV does not offer the control.
3. Check the key codes (88 / 87 on a Q80A remote; the Remapper shows yours while listening) and press **Assign keys**.

One press is one step (5 by default); holding a key does not repeat. The keys stop changing channels everywhere, Vetro TV Tuner included.

**Press "Give keys back" before switching the Shard off or removing it.** Otherwise the shortcuts stay in the Remapper and open an
app that does not exist. They can also be deleted there.

## How it works

The Shard intercepts two app ids that belong to no app (`vetro.brightness.up`, `vetro.brightness.down`). The two Remapper shortcuts
"open" them, and Vetro calls the Shard. Needs a Vetro whose Remapper hands "Open app" to Shards (checked against 0.7.8).

## The bar

`brightness-bar.dll` (source and build script: `helpers/channel-brightness/`, window code and pictures from Vetro's launcher, MIT, (c) 2026
Vetro contributors) draws a window that takes no focus and no keys. It stays loaded and hidden while the Shard is on, because .NET takes
seconds to start. The Shard checks it against a pinned SHA-256 and unpacks it to `/home/owner/share/tmp/vetro-brightness` before every start;
that folder stays when the Shard is removed. Log: `/tmp/vetro-brightness.log`. If the bar cannot start, the keys work without it.

SHA-256: `8666d8a8ffd9b1aa03f433e0c029abbe2eef8847afcc73fbd31befec5f126607`

## Permissions

`exec`: the brightness is read and set over the TV's system bus as root, and the bar is started by the root agent.

## Commands it runs

| Command | Why |
| --- | --- |
| `busctl --system call org.tizen.tv.avoc … GetBacklight i 0` | read the brightness |
| `busctl --system call org.tizen.tv.avoc … SetBacklight ii <0-50> 0` | set it |
| `systemctl stop` / `systemd-run --unit=vetro-brightness-bar … dotnet …/brightness-bar.dll --edge <place>` | stop and start the bar (with `kill -9` for a bar left over) |
| `echo <0-50>` into `/tmp/vetro-brightness.ctl` | show a level |

## Network

Only Vetro itself, on the TV: `GET/POST /remap` and `POST /input` when the page is open or a button is pressed.

## Data it keeps

The step, the two key codes and the place of the bar, in `ctx.config`.

The keys (0.1.0) and the bar (0.2.0) were tried on a TV.
