# Reef Light

A Web Bluetooth controller for a WEEK AQUA 10-channel reef light
(Bluetooth family code 5748, e.g. Z400 Sea-Z).

Unofficial: not made by or affiliated with WEEK AQUA.

## Use
- iPhone: open the GitHub Pages link in the **Bluefy** browser.
- PC / Android: open it in Chrome or Edge.
- Close the official app first; the light accepts one connection at a time.

## Features
- **Light**: 10 channel sliders + master, power cap like the official app, fan, saved scenes.
- **Presets**: the app's 9 originals plus ~25 more (daylight, actinic, coral colour, viewing, sun & sky, night).
- **Effects**: 12 live effects streamed from the page (lightning, clouds, storm front, shimmer,
  breathing, fluoro pulse, colour wave, sunrise, sunset, moonrise, feeding dim, photo mode),
  the light's 3 built-in effects, and your own keyframe effects.
- **Day/Night**: a 24-hour timeline of up to 12 slots uploaded to the light (it runs on its own),
  templates, follow the real sunrise/sunset for your location, moon-phase moonlight,
  acclimation ramp, simple on/off window.
- **More**: backup/restore, channel-order test, raw commands, log.

## Files
- `js/protocol.js` – command frames
- `js/ble.js` – Web Bluetooth connection and paced send queue
- `js/presets.js`, `js/schedule.js`, `js/effects.js`, `js/store.js`, `js/app.js`

## Protocol (summary)
12-byte frames padded with `0x55`, written to service `FFF0`, characteristic `FFF2`,
about 500 ms apart. Levels are 0–100% → `0x00`–`0xF0`.

| Purpose | Frame |
|---|---|
| Clock | `FF hh mm ss 55…` (decimal digits written as hex) |
| After clock | `F9 55…` |
| Manual / timeline mode | `FD F1 55…` / `FD F2 55…` |
| Channel levels | `FB FD` + 10 levels (UVA, UV, Violet, Light Blue, Royal Blue, Deep Blue, Cool Blue, Green, Red, Cool White) |
| On/off window | `FE FD sh sm eh em 00 0r 55 55 55 55` |
| Timeline slot n (1–12) | window `FE Fn sh sm eh em 55…`, levels `FB Fn` + 10 levels (n = 1–9, A, B, C) |
| Clear slot n | `FE Fn 00 00 00 00 55…`, `FB Fn 00…` |
| Built-in effects | `F7 F1` storm, `F7 F2` cloud, `F7 F3` colour cycle |
| Fan | `FC xx 55…` (0–100% → `0x00`–`0xEB`) |
