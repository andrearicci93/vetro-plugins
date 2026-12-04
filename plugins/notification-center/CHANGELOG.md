# Changelog

## 0.31.4

- **Scenes:** a wide picture in an `img` element (for example a camera photo) now has nearly straight corners (radius up to 6 px); a logo, which is about square, keeps its rounded corners.

## 0.31.3

- **Scenes:** the picture of an `img` element now fills its rectangle, keeping its shape (before it was fitted into a square of the shorter side, so a photo came out small). Logos in a square element look the same as before.

## 0.31.2

- **Panel:** a scene sent from "Try" (for example the scoreboard bar) is removed from the screen by itself after 20 seconds, and a new button "Remove from screen" removes the test scenes at once (`POST dismiss`).

## 0.31.1

- **Fix:** the glass bar, the panel and `overlay` move again when `overlayMotion` is on, as with the old helper: they come in after 0.6 s over 0.6 s (the bar also slides 90 px from its edge, bottom or top), leave over the last 0.4 s, a light runs along the bottom and the highlighted logo swells every 2.5 s. With `overlayMotion` off the bar is simply there and then gone. The scene format for Shards is unchanged: the motion belongs to the Shard's own looks and travels in the helper's job file (`fx`), which a sender's scene cannot set.

## 0.31.0

- **Scenes:** `POST notify` accepts `scene`, a limited drawing (boxes, texts, up to three pictures: `image`, `image2`, new `image3`) that the sender builds and the hub only checks and draws; an invalid scene is refused with 400 and the reason. New field `lane` (`bar`, `corner`, `panel`). New routes `POST show`, `POST dismiss` and `GET examples`. `GET api` lists the features `scene`, `show` and `dismiss` and describes the format.
- **One helper, three lanes:** the overlay helper stays running with one window per lane (no kill and launch for each notification); one scene at a time per lane, `priority: high` first, a panel puts the bar and the corner aside.
- **Change inside:** `glass`, `panel` and `overlay` are now scenes built by the hub and drawn by the same helper; the look is meant to be the same, but it was not seen on a TV yet. `overlay/Overlay.cs` is gone.
- **Removed:** the "Surprise" tunes. `POST play` takes only `{sound, volume?}` (`song` now answers 400) and `GET sounds` has no `songs`.
- **Smaller package:** `emoji.json` (the full Unicode list) is gone; `GET emoji` answers a short built-in list of about 60 common emoji in the same shape.
- The Shard's button in the Vetro list now says "Notification Center" (`ui.label`).
- **New panel** (4 tabs: Notices with the status and the log, one line per message, Senders, Settings, System with the tests; the version Marcelo saw on the TV): it replaces the old one and uses only routes the hub already had, plus `GET examples` for the test scenes. The icon picker is gone from it. Requests without `scene` work as before.

## 0.30.22

- Smaller panel. Removed the TV preview, the "Request for other apps and Shards" block, the documentation list and the webhook editor.
- Instead, a card "Help on GitHub" links to a request generator (English and Portuguese, also creates and deletes webhooks) and to the documentation, each with a button that copies the address.
- Saved webhooks keep working and every API route is unchanged. "Repeats and unknown senders" stays.

## 0.30.21

- New field `sourceTime`: the time the source published the news, shown before the message.

Older versions (0.30.20 and before): see the git history of this folder.
