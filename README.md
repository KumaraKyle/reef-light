# Reef Light

A single-page Web Bluetooth controller for a WEEK AQUA 10-channel reef light
(Bluetooth family code 5748, e.g. Z400 Sea-Z).

Unofficial: not made by or affiliated with WEEK AQUA.

## Use
- iPhone: open the GitHub Pages link in the **Bluefy** browser.
- PC / Android: open it in Chrome or Edge.
- Close the official app first; the light accepts one connection at a time.

## Protocol (summary)
12-byte frames padded with `0x55`, written to service `FFF0`, characteristic `FFF2`,
about 500 ms apart. Levels are 0–100% → `0x00`–`0xF0`.

| Purpose | Frame |
|---|---|
| Clock | `FF hh mm ss 55…` (decimal digits written as hex) |
| After clock | `F9 55…` |
| Simple / advanced mode | `FD F1 55…` / `FD F2 55…` |
| Channel levels | `FB FD` + 10 levels (UVA, UV, Violet, Light Blue, Royal Blue, Deep Blue, Cool Blue, Green, Red, Cool White) |
| On/off window | `FE FD sh sm eh em 00 0r 55 55 55 55` |
| Effects | `F7 F1` storm, `F7 F2` cloud, `F7 F3` colour cycle |
| Fan | `FC xx 55…` (0–100% → `0x00`–`0xEB`) |
