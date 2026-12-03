/* Saved settings. The light can't report its state, so everything is kept here. */
import { presetLevels } from "./presets.js";
import { TEMPLATES } from "./schedule.js";

const KEY = "reefLight.v2", OLD_KEY = "reefLight.v1";

export function defaults() {
  return {
    levels: presetLevels("Mixed"), master: 100, fan: 100, live: true, lastPreset: "Mixed",
    simple: { onTime: "00:00", offTime: "00:00", ramp: 0 },
    lightMode: "simple",                         // "simple" | "timeline" (what we last told the light)
    gap: 250, speedMigrated: true,             // ms between commands (official app uses 500)
    keepAlive: true,
    channelMap: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],  // logical channel -> byte position (set by the colour check)
    scenes: [],                                  // [{id, name, levels}]
    schedule: {
      steps: TEMPLATES[0].make(), templateId: "mixed",
      intensity: 100, moonPhase: false,
      lat: null, lon: null, sunOffset: 0,
      accl: { on: false, from: 50, days: 30, startDate: null },
      lastUpload: null,
    },
    custom: [],                                  // custom effects [{id, name, loop, keys:[{name, levels, fade, hold}]}]
    effectOpts: {},
    lightFxColours: {},                          // built-in effect code -> scene picker value                              // remembered options per live effect
  };
}

function merge(base, saved) {
  for (const k of Object.keys(saved || {})) {
    if (saved[k] && typeof saved[k] === "object" && !Array.isArray(saved[k]) && base[k] && typeof base[k] === "object" && !Array.isArray(base[k]))
      merge(base[k], saved[k]);
    else base[k] = saved[k];
  }
  return base;
}

export function load() {
  const s = defaults();
  try {
    const v2 = localStorage.getItem(KEY);
    if (v2) {
      const saved = JSON.parse(v2);
      if (!saved.speedMigrated) { if (saved.gap === 500) saved.gap = 250; saved.speedMigrated = true; }  // old default → faster default
      return merge(s, saved);
    }
    const v1 = JSON.parse(localStorage.getItem(OLD_KEY) || "null");
    if (v1) {                                    // carry over the first version's settings
      ["levels", "master", "fan", "live", "lastPreset"].forEach(k => { if (v1[k] != null) s[k] = v1[k]; });
      s.simple = { onTime: v1.onTime || "00:00", offTime: v1.offTime || "00:00", ramp: v1.ramp || 0 };
      s.scenes = (v1.scenes || []).map((sc, i) => ({ id: "s" + Date.now() + i, name: sc.name,
        levels: sc.levels.map(p => p * (sc.master ?? 100) / 100) }));
    }
  } catch (e) { console.warn("Settings reset:", e); }
  return s;
}
export const save = s => localStorage.setItem(KEY, JSON.stringify(s));
export const uid = () => Math.random().toString(36).slice(2, 9);
