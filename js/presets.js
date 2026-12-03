/* Preset library. Channel order:
   UVA, UV, Violet, Light Blue, Royal Blue, Deep Blue, Cool Blue, Green, Red, Cool White.
   Values are percent. The "WEEK AQUA" group is copied byte-for-byte from the
   official app; the rest are this page's own. Anything over the 100% power
   budget is scaled down automatically when sent. */
import { pctFromByte } from "./protocol.js";

const fromHex = hex => hex.match(/../g).map(h => pctFromByte(parseInt(h, 16)));

export const PRESET_GROUPS = [
  { group: "WEEK AQUA originals", items: [
    { name: "LPS",       levels: fromHex("F0186C7CC7489C00CE18") },
    { name: "SPS",       levels: fromHex("482424307CC9F078780C") },
    { name: "Mixed",     levels: fromHex("C0303078A07ACC24240E") },
    { name: "FOT",       levels: fromHex("A83E6C849054621AF078") },
    { name: "NPS",       levels: fromHex("C0543C84346084F0F099") },
    { name: "AB+",       levels: fromHex("241A1834F0F030184830") },
    { name: "Watch",     levels: fromHex("601818F01F1F18F0F0F0") },
    { name: "Algae",     levels: fromHex("000000009024C9F0F0F0") },
    { name: "Moonlight", levels: fromHex("F0000000000000000000") },
  ]},
  { group: "Daylight", items: [
    { name: "10K Daylight", levels: [10, 10, 15, 40, 45, 35, 40, 30, 30, 70] },
    { name: "14K Bright",   levels: [20, 20, 25, 45, 60, 50, 50, 20, 20, 50] },
    { name: "20K Crisp",    levels: [35, 35, 40, 50, 75, 65, 55, 10, 10, 35] },
    { name: "Midday Sun",   levels: [30, 30, 35, 50, 70, 60, 50, 20, 20, 50] },
    { name: "Overcast",     levels: [10, 10, 15, 30, 35, 30, 35, 15, 15, 40] },
  ]},
  { group: "Actinic", items: [
    { name: "Blue Sky",     levels: [40, 40, 45, 40, 85, 80, 50, 5, 5, 15] },
    { name: "Deep Actinic", levels: [60, 60, 60, 15, 95, 95, 20, 0, 0, 5] },
    { name: "Pure Actinic", levels: [80, 70, 70, 0, 100, 100, 0, 0, 0, 0] },
    { name: "Deep Ocean",   levels: [30, 30, 35, 10, 70, 90, 10, 0, 0, 0] },
  ]},
  { group: "Coral colour", items: [
    { name: "Fluoro Pop",    levels: [100, 90, 85, 10, 80, 70, 10, 0, 0, 0] },
    { name: "Coral Colour",  levels: [50, 50, 55, 35, 85, 75, 45, 10, 15, 20] },
    { name: "Zoa Glow",      levels: [90, 80, 80, 20, 70, 60, 15, 5, 0, 5] },
    { name: "SPS Growth",    levels: [40, 40, 45, 55, 90, 85, 60, 10, 10, 25] },
    { name: "LPS Soft",      levels: [35, 35, 40, 40, 70, 60, 40, 10, 10, 20] },
    { name: "Softie Gentle", levels: [20, 20, 25, 30, 50, 45, 35, 10, 10, 20] },
  ]},
  { group: "Viewing", items: [
    { name: "Display White", levels: [15, 15, 20, 50, 55, 45, 50, 40, 40, 80] },
    { name: "Photo Mode",    levels: [10, 10, 15, 55, 40, 30, 45, 45, 45, 90] },
    { name: "Full Spectrum", levels: [100, 100, 100, 40, 35, 35, 40, 100, 100, 40] },
    { name: "Natural",       levels: [5, 5, 10, 40, 35, 25, 35, 45, 50, 85] },
    { name: "Warm Glow",     levels: [0, 0, 5, 20, 25, 20, 20, 40, 70, 60] },
  ]},
  { group: "Sun & sky", items: [
    { name: "Dawn",        levels: [10, 10, 15, 10, 25, 25, 10, 0, 5, 0] },
    { name: "Golden Hour", levels: [5, 5, 10, 15, 25, 20, 15, 20, 45, 30] },
    { name: "Sunset",      levels: [15, 15, 20, 10, 40, 40, 10, 5, 20, 5] },
    { name: "Dusk",        levels: [15, 15, 20, 0, 25, 25, 0, 0, 0, 0] },
  ]},
  { group: "Night", items: [
    { name: "Moon Blue",   levels: [0, 0, 0, 3, 5, 8, 2, 0, 0, 0] },
    { name: "Moon Silver", levels: [0, 0, 0, 3, 3, 3, 3, 0, 0, 3] },
    { name: "Night Watch", levels: [0, 0, 0, 0, 10, 10, 0, 0, 0, 0] },
    { name: "Off",         levels: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  ]},
];

export const ALL_PRESETS = PRESET_GROUPS.flatMap(g => g.items.map(p => ({ ...p, group: g.group })));
export function presetLevels(name) {
  const p = ALL_PRESETS.find(x => x.name === name);
  return p ? p.levels.slice() : new Array(10).fill(0);
}
