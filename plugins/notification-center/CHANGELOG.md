# Changelog

## 0.30.22

- Smaller panel. Removed the TV preview, the "Request for other apps and Shards" block, the documentation list and the webhook editor.
- Instead, a card "Help on GitHub" links to a request generator (English and Portuguese, also creates and deletes webhooks) and to the documentation, each with a button that copies the address.
- Saved webhooks keep working and every API route is unchanged. "Repeats and unknown senders" stays.

## 0.30.21

- New field `sourceTime`: the time the source published the news, shown before the message.

## 0.30.20

- Removed `imageFull` (0.30.18, 0.30.19): the picture stayed black on the TV it was tried on.
- Removed the unreleased try at a button on the `panel` look: a `panel` request with an `action` is the full-screen card again.

## 0.30.19

- `imageFull`: the picture is drawn as the screen background; as an element it stayed black on a TV.

## 0.30.18

- New field `imageFull`: the picture fills the full-screen card, not darkened, with the text in a small strip at the bottom.

## 0.30.17

- A notification older than one hour is deleted from the sent list (**Recently sent**, `GET recent`, `GET notify-status`) and from the TV's storage.

## 0.30.16

- Panel: the pairing chip left the top bar; pairing is still listed in **System**.

## 0.30.15

- Panel: the choice for sending from another device is labelled **OTHER**.

## 0.30.14

- Panel: **Send from another device** is now one more choice in the selector of **Request for other apps and Shards**, with the same Copy button.
- Panel: the read-only list of senders left **System**; they are switched in **Settings**.

## 0.30.13

- Panel: the **Companion app** note left **System**.

## 0.30.12

- Panel: **Repeats, unknown senders and webhooks** moved to **System**.

## 0.30.11

- Panel: the **Senders** tab joined **Settings**: senders above the quiet hours, repeats and webhooks folded below them.

## 0.30.10

- Panel: **Recently sent** is back in **System**, and the tab left behind is now **Senders**.
- Panel: the API reference and **Try the API** gave way to links to the guide and API.md on GitHub. **Send from another device** and **Request for other apps and Shards** stay.

## 0.30.9

- Panel: the **Try it** tab joined **Send**: examples, ways to show a message, sounds and songs sit under the preview, with compact buttons that show only the name.

## 0.30.8

- Panel: in **Recently sent**, **Refresh** sits on the same line as the filters, aligned to the right, instead of touching them from above.

## 0.30.7

- The **Senders and rules** tab is now **Senders and history**: each sender is only switched on or off (what it sends is set in its own Shard), and the log moved there from System. The sender editor left the panel; `profiles` works as before, and saved defaults, keys and categories are kept. Repeats, unknown senders and webhooks are in a folded group.

## 0.30.6

- The Settings tab no longer has the Backup card; `GET export` and `POST import` work as before. Reset settings stays, in a card of its own.

## 0.30.5

- The Send tab no longer asks how urgent a notification is; `priority` in a request and the sender rule work as before.

## 0.30.4

- Documentation brought up to date. No change in behaviour.

## 0.30.3

- The default look is now `glass`: a request without `mode` is the glass bar (the banner when the helper cannot run). A TV that saved another default keeps it.
- One bar only: the panel offers the glass bar, and `mode: overlay` is drawn as it. Turn "Animate the bar" off for a still bar.
- Panel: the native banner look is now called "Samsung".

## 0.30.2

- The panel no longer offers "Both"; requests with `mode: both` work as before.

## 0.30.1

- The club goal examples left the panel: the news Shard (Match alerts) simulates goals itself, with its own clubs and options.

## 0.30.0

- New field `highlight` (`image` or `image2`): that logo fades in and out in `glass` and `panel` (setting `overlayMotion` on), for example the club that scored.

## 0.29.0

- New looks: `mode: glass` (animated glass bar) and `mode: panel` (large dark panel, no buttons). `overlay` stays the flat bar.
- A banner with a picture is a banner again unless `bannerImageAsBar` is on.
- Settings `defaultMode`, `overlayPosition`, `overlayMotion`, `overlayDuration`.
- Titles and messages are cut by their real width.

## 0.27.0

- **Pictures for every Shard (club logos and the like):** new field `image2`, a second picture with the same rules as `image` (home and away). The bottom toast draws `image` on the left and `image2` on the right; the full-screen card shows both. `GET api` lists the feature `image2`; `GET notifications`, `GET recent` and `GET img?kind=image2` carry it, and Resend keeps it.
- **Change:** a banner request (or one without `mode`) that has a picture (`image`, `app` or `image2`) is shown as the bottom toast, because the Samsung banner cannot show pictures. When the bar cannot be drawn it stays a banner; requests without a picture are unchanged.
- **Bottom toast:** palette and grey PNGs with 1, 2 or 4 bits are drawn too; a logo that is not square keeps its shape; no empty space is left for a picture that cannot be decoded.

## 0.26.1

- **Fix:** when the banner service says it could not post a banner, or could not read the queue, the open app screen posts the banner instead of leaving it to nobody; a banner the service did post is still not repeated.

## 0.26.0

- **Panel:** a sender says what changes on the TV while one of its controls is off; the "New" mark goes away once the sender is opened (`seen.<source>.opened`, `POST profiles` `{source, opened: true}`); Try it has an example for each category (goal, civil protection, weather, news, reminder); Resend in the log also sends the sender (`source`), so its rules apply again, and a sender with a key refuses it; a message sent without a volume is resent at full volume, not at the lowest; on a phone the four ways of showing a message sit in two rows.
- **Fix:** a refused `POST service-report` no longer counts as a living banner service (which stopped the app screen from posting banners for 10 minutes).
- **Documentation:** `API.md` and `GET api` now give `priority`, `action` and `svc` in `GET notifications`, the fields of `GET recent`, the real time limits of a picture download (8 s per silent connection, 10 s in total), the `sound` and `volume` of webhooks, `handoff` in the status, the `key` field and a security note on what a sender defines.

## 0.25.0

- **The hub for every Shard:** new fields `category`, `ttl` and `replace`; every answer says what happened (`status`, `reason`, `effective`) and `GET notify-status` tells it later; `GET api` lists `features`.
- **Who decides:** each sender can have defaults per category and can be stopped from choosing the sound, how it appears or sending urgent ones. Senders appear by themselves with their categories.
- **Smaller package:** the emoji list keeps fewer search words (names in English and Portuguese still work), so that the TV accepts the package (516 KiB at most).
- **Panel:** Senders and rules shows the list and the chosen sender; the log in System shows sender, category and result, with filters; a chip warns about notifications that did not arrive.

Older versions: see the git history of this folder.
