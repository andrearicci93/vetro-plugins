# Xtream

A live-channel catalog and player for an Xtream/IPTV **bridge that you run on your own LAN**. The Shard adds a
dashboard tab (search by name or number, filter by category, pick a channel), a launcher tile and a Control center
card. Playing a channel opens a full-screen Tizen window on the TV that loads the bridge's player page. The bridge is
not part of this Shard: you provide it, and tell the Shard where it is (`bridgeHost`, `bridgePort`).

The UI text is in Brazilian Portuguese; this README is in English like the other Shards.

## How to use

1. Install the Shard, switch it on, open the **Xtream** tab in the dashboard.
2. Open **Ponte (endereço na rede local)**, type the bridge's IPv4 address or simple hostname and its port, press
   **Salvar**. Until you do, the page says the bridge is not configured and every route that needs it answers with a
   readable error (HTTP 503); nothing is sent anywhere.
3. Pick a channel to open the player on the TV, or press **Abrir catálogo na TV**. **Fechar player na TV** closes it.
   On the remote, Back, Exit or Escape closes the player.
4. The launcher tile "Xtream" and the Control center card do the same as **Abrir catálogo na TV**.

Valid values: `bridgeHost` is an IPv4 address (four octets, 0-255) or a simple hostname (letters, digits, hyphens and
dots; a name made only of digits and dots must be a real IPv4); `bridgePort` is an integer from 1 to 65535. Anything
else is rejected when saving, and a `config.json` with other values is treated as "not configured".

## Permissions

`exec`: the player is a small compiled helper (`OpenPlayer.dll`, source in this folder) that the TV has to start as a
systemd unit with the Wayland/EFL environment of the TV session, and stop again. A Shard cannot open a window on the TV
screen any other way.

## Commands it runs

All of them go through `ctx.execute`. The bridge origin is validated (see above) and shell-quoted before it is put in a
command; the channel id is digits only.

| Command | Why |
| --- | --- |
| `exec 9>'<ctx.dir>/player.lock'; /usr/bin/flock -n 9` | one open/close sequence at a time; a second press while one is running is refused |
| `systemctl kill -s KILL vetro-xtream-player.service`, `systemctl stop --no-block vetro-xtream-player.service` | close a player that is already open (this Shard's own transient unit) |
| `systemctl show -p ActiveState --value vetro-xtream-player.service`, `systemctl reset-failed vetro-xtream-player.service`, `sleep 0.25` | wait up to 7 s for the old unit to be gone and clear a failed state, so the next open does not hit "unit already exists" |
| `base64 -d < OpenPlayer.dll.gz.b64 \| gzip -d > OpenPlayer.dll.new`, `mv`, `umask 077` | unpack the bundled helper (a bundle holds text only) into the Shard's own folder |
| `systemd-run --quiet --collect --unit=vetro-xtream-player --property=TimeoutStopSec=4s --setenv=… /usr/bin/dotnet <ctx.dir>/OpenPlayer.dll http://<host>:<port> [channel-id]` | start the player window; the `--setenv` values are `HOME=/home/owner`, `XDG_RUNTIME_DIR=/run`, `WAYLAND_DISPLAY=wayland-0` and the two .NET diagnostics switches set to `0` |
| `systemctl stop --no-block vetro-xtream-player.service` | the **Fechar player na TV** button, and `stop()` when the Shard is switched off |

The helper runs as root (it is started through the TV agent) and, apart from opening the window and loading one page,
does nothing: no shell commands, no files, no listener. It runs on the TV's existing .NET 3.1 runtime at
`/usr/bin/dotnet`; nothing is installed.

## Control center card and launcher tile

- **Card "Xtream"**: one row, **Abrir catálogo de canais**. `card()` only reads the config (no network, no commands);
  with no bridge configured it adds the note "Ponte não configurada". OK on the row (`cardSelect('open')`) opens the
  player on the catalog page, as above. Any other row id, or no configuration, answers `{ok: false, note}` without
  running anything. Nothing on the card turns something on or off.
- **Tile "Xtream"** (`intercepts`, app id `local.xtream.catalog`): it is not a real Tizen app. Put it on the launcher with
  the "Open app" action and that id; the Shard then opens the same player. Without a configured bridge it declines.

## Network

Only the bridge you configure, over plain HTTP, no credentials:

- From the Shard (the TV's Vetro process): `GET /catalog.json` (cached for 15 minutes; at most 4 MiB, 18 s timeout) and
  `GET /logo/<id>` (image only).
- From the player window (the TV's WebView): `GET /watch` and `GET /watch?id=<id>` on the same origin. What that page
  loads next (the HLS playlists and segments) is decided by the bridge; the contract below expects it to serve them from
  the same origin.

No other host is contacted, and nothing about the TV or the user is sent.

### The bridge contract

The Shard works with any server that answers this, on `http://<bridgeHost>:<bridgePort>`:

| Request | Answer |
| --- | --- |
| `GET /catalog.json` | `200` and a non-empty JSON array of objects, at most 4 MiB. Required: `id` (string of 1-10 digits) and `name` (string). Optional: `genre` (string, fills the category filter) and `logo` (the path `/logo/<id>`). Any other member is passed through untouched. The channel number shown (3000, 3001, …) is the position in the array, added by the Shard. One invalid row makes the whole catalog invalid. |
| `GET /logo/<id>` | `200` with `Content-Type` `image/png`, `image/jpeg`, `image/webp`, `image/gif` or `image/avif`; anything else is shown as no logo |
| `GET /watch` | `200` and an HTML page that the player opens full screen: the channel catalog / entry page |
| `GET /watch?id=<id>` | `200` and an HTML page that plays channel `<id>` (a catalog `id`), normally HLS from the same origin |

The player window closes when the user presses Back, Exit or Escape, and also when the page navigates to a URL that
starts with `<origin>/watch` and ends with `#fechar`. The page runs in the TV's WebView with the TV's own privileges
for web content, so only point the Shard at a bridge you trust.

The Shard's own routes (`/plugins/xtream/api/…`) are `ui`, `config` (GET/POST), `catalog.json`, `health`, `logo/<id>`,
`play/<id>` (POST), `open` (POST) and `close` (POST).

## Data it keeps

- `config.json`: `{"bridgeHost": "…", "bridgePort": 1234}`, the address you saved. Nothing else, no credentials.
- In the Shard's folder: the unpacked `OpenPlayer.dll` (and a temporary `OpenPlayer.dll.new`) and the lock file
  `player.lock`.
- A transient systemd unit `vetro-xtream-player` while the player is open; no unit file is installed.
- The catalog is cached in memory only, and dropped when the address changes or the Shard stops.

`stop()` destroys any request to the bridge that is still in flight and closes the player. The Shard has no timers.

## Tested

- Samsung UN70AU7700 (2021, Tizen 6.0, firmware T-KSU2EUABC-2310.0), Vetro 0.7.7, root connected. This is the build of this PR, installed from `dist/xtream-1.0.0.vplugin`.
- Before configuring: `config` answered `configured: false` and `health` answered the "bridge not configured" message. After saving the host and port through the form route: `health` returned 4,523 channels. A host with a space and a port of 99999 was refused and the saved config did not change.
- The player opened on the catalog page 3 times in a row (the first took 5 s, the next two 0.5 s each), and one channel (`Globo SP FHD`) was started through `play/<id>`. The bridge log showed `player_playing` and `player_progress` for that channel and its segments 1319 to 1324 delivered in order, over about 35 s. The log also showed one `player_error_media4`, after which the page switched to the TV's native HLS engine: that is how this TV behaves with the bridge's MSE path.
- **Not verified yet (pending):** the Home block and the Control center card on the TV screen, picture and sound of the channel (only the bridge log and the helper's own reports were read), and Vetro versions other than 0.7.7.

## Helper source and build

`OpenPlayer.cs` is the complete readable source of the helper. The compiled `OpenPlayer.dll` is stored as
`OpenPlayer.dll.gz.b64` because a bundle holds text only. It is compiled code, not JavaScript.

- The program takes `OpenPlayer <origin> [channel-id]`. The origin must be `http://<IPv4 or simple hostname>:<port 1-65535>`
  with nothing after the port, and the id digits only; anything else exits with code 2 before touching any
  window or library. The URL it opens is always `<origin>/watch` or `<origin>/watch?id=<id>`.
- `helpers/xtream/OpenPlayer.csproj` and `helpers/xtream/global.json` pin **.NET SDK 8.0.100** (roll-forward disabled) and
  target `netcoreapp3.1`, the runtime of the TV. The build is deterministic and has no debug paths.
- DLL SHA-256 (the program inside the payload):
  `12fc8c04f0c8cada58268cb728d83a002ba2ec6b33c6493df4657c66a1948559`
- `node scripts/build-xtream-helper.cjs` rebuilds the payload; with `--check` it rebuilds the DLL and compares its
  SHA-256 with the one decoded from `OpenPlayer.dll.gz.b64`, with the one decoded from the committed `.vplugin`, and
  with the hash above. The `xtream-helper` CI job runs it with SDK 8.0.100.
