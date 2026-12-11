# Arn0+

Lets the Arn0+ launcher switch the TV panel off when its screen saver goes black. The screen-off request is a fixed command through Vetro's root agent; any remote button wakes the panel.

## Permissions

`exec`: required to ask Vetro's root agent to run Samsung's display-service command.

## Commands it runs

| Command | Why |
| --- | --- |
| `[ $(( $(date +%s) - <request-time> )) -le 15 ]` | Refuse a command if Vetro's root agent is executing it more than 15 seconds after the launcher asked. |
| `date +%s` | Read the current time for the age guard. |
| `busctl --timeout=3 call org.tizen.system.deviced /Org/Tizen/System/DeviceD/Display org.tizen.system.deviced.display ChangeState s lcdoff` | Switch the display to Samsung's Picture Off state while leaving sound on. |

The command is fixed; request data is never interpolated into it. `ctx.execute` has an 8-second timeout. The Shard reports success only when the TV returns `i 0`.

## Network

None. The Shard exposes only its Vetro-local API routes under `/plugins/arn0/api/`.

## Data it keeps

Only the most recent request's timestamp and result, in memory. Nothing is written to disk or `ctx.config`.

## API

- `POST /plugins/arn0/api/off` asks the TV to switch the panel off. A request received more than 15 seconds before the command runs is refused.
- `GET /plugins/arn0/api/status` reports the Shard version and the most recent request result.

## Install and test

Install the Shard from Vetro's catalog, switch it on, then in Arn0+ open **Settings → System → Vetro** and use **Test connection** and **Test screen off**. The screen wakes when any remote button is pressed.
