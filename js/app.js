import { CHANNELS, N, P, power, capPower, scale, clampPct, frame, MAX_SLOTS, setChannelMap, getChannelMap } from "./protocol.js";
import { ble, connect, disconnect, enqueue, clearQueue, sendAll, explain, probe } from "./ble.js";
import { PRESET_GROUPS, ALL_PRESETS, presetLevels } from "./presets.js";
import { TEMPLATES, makeDay, toSlots, uploadFrames, levelsAt, stepAt, toMin, fmtMin, sunTimes, moonPhase, drawGraph, sortedSteps } from "./schedule.js";
import { LIVE_EFFECTS, LIGHT_EFFECTS, EffectEngine, customFn, customLength } from "./effects.js";
import { load, save as saveState, uid } from "./store.js";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const state = load();
let saveTimer = null;
const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveState(state), 150); };
ble.gap = state.gap;
ble.keepAlive = state.keepAlive;
setChannelMap(state.channelMap);

/* ===================== Messages, log, status ===================== */
const logEl = $("log");
function log(t) { logEl.textContent += `[${new Date().toLocaleTimeString()}] ${t}\n`; logEl.scrollTop = logEl.scrollHeight; }
let msgTimer = null;
function msg(kind, title, detail = "") {
  const bar = $("msgbar");
  clearTimeout(msgTimer);
  bar.innerHTML = "";
  if (!title) return;
  const d = document.createElement("div");
  d.className = "msg " + kind;
  d.append(document.createTextNode(title));
  if (detail) { const s = document.createElement("small"); s.textContent = detail; d.append(s); }
  bar.append(d);
  if (kind === "ok") msgTimer = setTimeout(() => { bar.innerHTML = ""; }, 4000);
}
ble.onLog = log;
ble.onMessage = msg;
ble.onStatus = (kind, text) => {
  $("dot").className = "dot" + (kind === "ok" ? " ok" : kind === "busy" ? " busy" : "");
  $("statusText").textContent = text;
  $("btnConnect").textContent = kind === "ok" ? "Change" : "Connect";
  $("btnConnect").classList.toggle("primary", kind !== "ok");
};
ble.onFamily = code => {
  $("family").value = code + (code === "5748" ? " (reef, supported)" : " (not 5748!)");
  if (code !== "5748") msg("err", `This light reports family ${code}`, "This page is written for family 5748, so some commands may not match.");
};
// The light keeps its mode and on/off window across Bluetooth drops, so don't resend them on reconnect.
ble.onDisconnect = () => { if (engine.running) engine.stop(false); };

/* ===================== Light mode ===================== */
let sessionWindow = null;   // which on/off window we've sent this connection
function simpleWindowFrame(allDay) {
  let s = toMin(state.simple.onTime), e = toMin(state.simple.offTime);
  if (allDay || s === e) { s = 0; e = 1440; }
  return P.window(s, e, allDay ? 0 : state.simple.ramp);
}
function ensureManual(allDay = false) {
  const key = allDay ? "all" : `${state.simple.onTime}-${state.simple.offTime}-${state.simple.ramp}`;
  if (state.lightMode === "simple" && sessionWindow === key) return;
  enqueue(simpleWindowFrame(allDay), "window");
  enqueue(P.simpleMode(), "mode");
  sessionWindow = key;
  setMode("simple");
}
function setMode(m) { state.lightMode = m; save(); renderMode(); }
function renderMode() {
  const pill = $("modePill");
  if (engine.running) { pill.textContent = "Effect: " + engine.cur.name; pill.className = "pill effect"; }
  else if (state.lightMode === "timeline") { pill.textContent = "Day/night timeline"; pill.className = "pill timeline"; }
  else { pill.textContent = "Manual colours"; pill.className = "pill"; }
  const up = state.schedule.lastUpload;
  $("modeHint").textContent = state.lightMode === "timeline"
    ? "The light follows the uploaded timeline on its own. Changing colours switches it to manual."
    : up ? `Last timeline uploaded ${new Date(up.at).toLocaleString()}.` : "No timeline uploaded yet. Set one up in Day/Night.";
}

/* ===================== Channels ===================== */
const sliders = CHANNELS.map((c, i) => {
  const row = document.createElement("div");
  row.className = "ch";
  row.innerHTML = `<span class="sw" style="background:${c.color};color:${c.color}"></span>
    <label for="c${i}">${c.name}</label><input type="range" id="c${i}" min="0" max="100" step="1"><output id="o${i}"></output>`;
  $("channels").appendChild(row);
  const input = row.querySelector("input");
  input.addEventListener("input", () => {
    if (engine.running) engine.stop(false);
    state.levels[i] = +input.value; state.lastPreset = null; refresh(); liveSend();
  });
  return input;
});
const outputLevels = () => capPower(scale(state.levels, state.master / 100));

function refresh() {
  sliders.forEach((s, i) => { s.value = state.levels[i]; $("o" + i).textContent = Math.round(state.levels[i]) + "%"; });
  $("master").value = state.master; $("masterOut").textContent = state.master + "%";
  $("fan").value = state.fan; $("fanOut").textContent = state.fan + "%";
  const raw = power(scale(state.levels, state.master / 100));
  $("pwMeter").firstElementChild.style.width = Math.min(100, raw) + "%";
  $("pwMeter").classList.toggle("over", raw > 101);
  $("pwText").textContent = Math.round(raw) + "%" + (raw > 101 ? " → scaled to 100%" : "");
  document.querySelectorAll("[data-preset]").forEach(b => b.classList.toggle("sel", b.dataset.preset === state.lastPreset));
  $("btnLive").textContent = "Live: " + (state.live ? "on" : "off");
  save();
}
// Same order as the official app: colours, then on/off window, then manual mode.
function sendLevels(levels, allDay = false) { enqueue(P.levels(levels), "levels"); ensureManual(allDay); }
const sendColours = () => sendLevels(outputLevels());
// Send straight away while dragging; the queue keeps only the newest colours,
// so the light gets an update every "gap" ms instead of waiting for the finger to stop.
function liveSend() {
  if (!state.live || !ble.device) return;
  sendColours();
}
function applyLevels(levels, name = null) {
  if (engine.running) engine.stop(false);
  state.levels = levels.map(clampPct); state.master = 100; state.lastPreset = name;
  refresh();
  if (ble.device) sendColours();
}

$("master").addEventListener("input", e => { if (engine.running) engine.stop(false); state.master = +e.target.value; refresh(); liveSend(); });
$("fan").addEventListener("input", e => { state.fan = +e.target.value; refresh(); if (ble.device) enqueue(P.fan(state.fan), "fan"); });
$("btnLive").onclick = () => { state.live = !state.live; refresh(); };
$("btnSend").onclick = sendColours;
$("btnOn").onclick = () => { if (engine.running) engine.stop(false); sendColours(); };
$("btnOff").onclick = () => { if (engine.running) engine.stop(false); sendLevels(new Array(N).fill(0)); };
$("btnManual").onclick = () => { if (engine.running) engine.stop(false); sessionWindow = null; ensureManual(); sendColours(); };
$("btnRunTimeline").onclick = () => {
  if (!state.schedule.lastUpload) { msg("err", "No timeline on the light yet", "Open Day/Night, set it up, then tap Upload & run."); return; }
  if (engine.running) engine.stop(false);
  enqueue(P.clock(), "clock"); enqueue(P.afterClock(), "afterClock"); enqueue(P.advancedMode(), "mode");
  sessionWindow = null; setMode("timeline");
};

/* ===================== Scenes ===================== */
function swatch(levels) {
  return `<div class="swatch">${levels.map((v, i) => `<span style="background:${CHANNELS[i].color};opacity:${(0.12 + 0.88 * v / 100).toFixed(2)}"></span>`).join("")}</div>`;
}
function renderScenes() {
  const w = $("scenes");
  if (!state.scenes.length) { w.innerHTML = '<p class="hint" style="margin:0">No saved scenes yet. Saved scenes also appear in the timeline and effect editors.</p>'; return; }
  w.innerHTML = state.scenes.map(sc => `<div class="item">
      <button data-scene="${sc.id}">${esc(sc.name)}${swatch(sc.levels)}</button>
      <button class="small danger" data-del-scene="${sc.id}" aria-label="Delete ${esc(sc.name)}">✕</button></div>`).join("");
}
$("scenes").addEventListener("click", e => {
  const go = e.target.closest("[data-scene]"), del = e.target.closest("[data-del-scene]");
  if (go) { const sc = state.scenes.find(s => s.id === go.dataset.scene); if (sc) applyLevels(sc.levels); }
  if (del) {
    const sc = state.scenes.find(s => s.id === del.dataset.delScene);
    if (sc && confirm(`Delete scene "${sc.name}"?`)) { state.scenes = state.scenes.filter(s => s !== sc); save(); renderScenes(); }
  }
});
$("btnSaveScene").onclick = () => {
  const name = $("sceneName").value.trim() || `Scene ${state.scenes.length + 1}`;
  state.scenes.push({ id: uid(), name, levels: scale(state.levels, state.master / 100) });
  $("sceneName").value = ""; save(); renderScenes();
  msg("ok", `Saved "${name}"`);
};

/* Shared scene picker for timeline steps and custom effects */
function scenePicker(selected) {
  const opt = (v, t) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(t)}</option>`;
  let h = opt("cur", "Current sliders");
  if (state.scenes.length) h += `<optgroup label="My scenes">${state.scenes.map(s => opt("s:" + s.id, s.name)).join("")}</optgroup>`;
  h += PRESET_GROUPS.map(g => `<optgroup label="${esc(g.group)}">${g.items.map(p => opt("p:" + p.name, p.name)).join("")}</optgroup>`).join("");
  if (selected && !h.includes(`value="${esc(selected)}"`)) h = opt(selected, "(" + selected.replace(/^.:/, "") + ")") + h;
  return h;
}
function resolveScene(v) {
  if (v === "cur") return { name: "Custom colours", levels: scale(state.levels, state.master / 100) };
  if (v.startsWith("s:")) { const s = state.scenes.find(x => x.id === v.slice(2)); return s ? { name: s.name, levels: s.levels.slice() } : null; }
  if (v.startsWith("p:")) return { name: v.slice(2), levels: presetLevels(v.slice(2)) };
  return null;
}

/* ===================== Presets ===================== */
$("presetGroups").innerHTML = PRESET_GROUPS.map(g => `<h3>${esc(g.group)}</h3><div class="grid">${
  g.items.map(p => `<button class="preset" data-preset="${esc(p.name)}"><b>${esc(p.name)}</b>${swatch(p.levels)}</button>`).join("")}</div>`).join("");
$("presetGroups").addEventListener("click", e => {
  const b = e.target.closest("[data-preset]");
  if (b) applyLevels(presetLevels(b.dataset.preset), b.dataset.preset);
});

/* ===================== Effects ===================== */
const engine = new EffectEngine({
  send: lv => enqueue(P.levels(lv), "levels"),
  onState: s => {
    const np = $("nowPlaying");
    document.querySelectorAll(".fx").forEach(f => f.classList.toggle("playing", s.playing && f.dataset.fx === s.id));
    if (s.playing) {
      np.classList.remove("hidden");
      np.innerHTML = `<div class="row" style="align-items:center"><span style="flex:3">Playing: <b>${esc(s.name)}</b><small>Keep this page open and the screen on.</small></span><button class="small" id="btnStopFx">Stop</button></div>`;
      $("btnStopFx").onclick = () => engine.stop(true);
    } else {
      np.classList.add("hidden");
      sessionWindow = null;
      if (s.finished && s.final) { state.levels = s.final.map(clampPct); state.master = 100; state.lastPreset = null; refresh(); }
      if (ble.device && (s.finished || s.restore)) { enqueue(P.levels(s.finished ? s.final : outputLevels()), "levels"); ensureManual(); }
    }
    renderMode();
  },
});
function playEffect(id, name, fn, opts) {
  if (!ble.device) { msg("err", "Not connected", "Tap Connect first."); return; }
  engine.play({ id, name, fn, opts, base: outputLevels(), interval: Math.max(250, state.gap) });
  ensureManual(true);
  renderMode();
}

function paramHtml(fx) {
  const o = state.effectOpts[fx.id] || {};
  return fx.params.map(p => {
    const v = o[p.key] ?? p.default;
    if (p.type === "select") return `<label class="field">${p.label}<select data-p="${p.key}">${
      p.options.map(([val, t]) => `<option value="${val}"${+val === +v ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;
    return `<label class="field">${p.label} <span data-out="${p.key}">${v}${p.unit || ""}</span>
      <input type="range" data-p="${p.key}" min="${p.min}" max="${p.max}" value="${v}"></label>`;
  }).join("");
}
$("liveFx").innerHTML = LIVE_EFFECTS.map(fx => `<div class="fx" data-fx="${fx.id}">
  <button data-open="${fx.id}"><span class="ic">${fx.icon}</span><span class="t"><b>${fx.name}</b><span>${fx.desc}</span></span></button>
  <div class="opts"><div class="grid2">${paramHtml(fx)}</div>
    <div class="row" style="margin-top:8px"><button class="primary" data-play="${fx.id}">Play</button></div></div></div>`).join("");
$("liveFx").addEventListener("click", e => {
  const open = e.target.closest("[data-open]"), play = e.target.closest("[data-play]");
  if (open) open.parentElement.classList.toggle("open");
  if (play) {
    const fx = LIVE_EFFECTS.find(f => f.id === play.dataset.play);
    const opts = {};
    fx.params.forEach(p => { opts[p.key] = +(state.effectOpts[fx.id]?.[p.key] ?? p.default); });
    playEffect(fx.id, fx.name, fx.fn, opts);
  }
});
$("liveFx").addEventListener("input", e => {
  const el = e.target.closest("[data-p]"); if (!el) return;
  const id = el.closest(".fx").dataset.fx;
  (state.effectOpts[id] ||= {})[el.dataset.p] = +el.value;
  const out = el.closest(".fx").querySelector(`[data-out="${el.dataset.p}"]`);
  if (out) out.textContent = el.value + "%";
  save();
});

const lfxSrc = f => state.lightFxColours[f.code] || f.colours;
function renderLightFx() {
  $("lightFx").innerHTML = LIGHT_EFFECTS.map(f => {
    const sc = resolveScene(lfxSrc(f));
    return `<div class="lfx">
      <div class="t"><b>${f.icon} ${esc(f.name)}</b><span>${esc(f.desc)}</span></div>
      <label class="field">Colours<select data-lfxsrc="${f.code}">${scenePicker(lfxSrc(f))}</select></label>
      ${sc ? swatch(sc.levels) : ""}
      <button class="primary" data-lfx="${f.code}">Play ${esc(f.name)}</button></div>`;
  }).join("");
}
renderLightFx();
$("lightFx").addEventListener("change", e => {
  const s = e.target.closest("[data-lfxsrc]"); if (!s) return;
  state.lightFxColours[s.dataset.lfxsrc] = s.value; save(); renderLightFx();
});
$("lightFx").addEventListener("click", e => {
  const b = e.target.closest("[data-lfx]"); if (!b) return;
  if (!ble.device) { msg("err", "Connect to the light first"); return; }
  if (engine.running) engine.stop(false);
  const f = LIGHT_EFFECTS.find(x => x.code === b.dataset.lfx), sc = resolveScene(lfxSrc(f));
  ensureManual();                                 // mode first, so it can't cancel the effect
  enqueue(P.effect(f.code, sc ? sc.levels : null), "levels");
  msg("ok", `${f.name} running on the light`, sc ? `Colours: ${sc.name}` : "");
});

/* Custom effects */
let draft = null;
function renderCustom() {
  const w = $("customList");
  w.innerHTML = state.custom.length ? state.custom.map(c => `<div class="item">
      <button data-cplay="${c.id}">▶ ${esc(c.name)} <small style="color:var(--muted)">${c.keys.length} steps · ${fmtLen(customLength(c))}${c.loop ? " · loops" : ""}</small></button>
      <button class="small" data-cedit="${c.id}">Edit</button>
      <button class="small danger" data-cdel="${c.id}" aria-label="Delete ${esc(c.name)}">✕</button></div>`).join("")
    : '<p class="hint" style="margin:0">Make your own: a list of scenes with fade and hold times, played once or looped.</p>';
}
const fmtLen = s => s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`;
$("customList").addEventListener("click", e => {
  const p = e.target.closest("[data-cplay]"), ed = e.target.closest("[data-cedit]"), d = e.target.closest("[data-cdel]");
  if (p) { const c = state.custom.find(x => x.id === p.dataset.cplay); playEffect(c.id, c.name, customFn(c), {}); }
  if (ed) openEditor(state.custom.find(x => x.id === ed.dataset.cedit));
  if (d) { const c = state.custom.find(x => x.id === d.dataset.cdel);
    if (c && confirm(`Delete effect "${c.name}"?`)) { state.custom = state.custom.filter(x => x !== c); save(); renderCustom(); } }
});
function openEditor(c) {
  draft = c ? JSON.parse(JSON.stringify(c)) : { id: null, name: "", loop: true, keys: [
    { src: "p:Blue Sky", name: "Blue Sky", levels: presetLevels("Blue Sky"), fade: 5, hold: 10 },
    { src: "p:Fluoro Pop", name: "Fluoro Pop", levels: presetLevels("Fluoro Pop"), fade: 5, hold: 10 }] };
  $("fxName").value = draft.name; $("fxLoop").checked = draft.loop;
  $("fxEditor").classList.remove("hidden");
  renderKeys();
  $("fxEditor").scrollIntoView({ behavior: "smooth", block: "start" });
}
function renderKeys() {
  $("fxKeys").innerHTML = draft.keys.map((k, i) => `<div class="key" data-k="${i}">
    <div class="top"><select data-kf="src">${scenePicker(k.src || "")}</select>
      <button class="small danger" data-kdel="${i}" aria-label="Remove step">✕</button></div>
    <div class="bot"><label class="field">Fade in (s)<input type="number" min="0" max="3600" step="0.5" data-kf="fade" value="${k.fade}"></label>
      <label class="field">Hold (s)<input type="number" min="0" max="3600" step="0.5" data-kf="hold" value="${k.hold}"></label></div></div>`).join("");
  $("fxLen").textContent = `Length: ${fmtLen(customLength(draft))}${draft.loop ? ", then repeats" : ""}.`;
}
$("fxKeys").addEventListener("change", e => {
  const box = e.target.closest("[data-k]"); if (!box) return;
  const k = draft.keys[+box.dataset.k], f = e.target.dataset.kf;
  if (f === "src") { const r = resolveScene(e.target.value); if (r) { k.src = e.target.value; k.name = r.name; k.levels = r.levels; } }
  else k[f] = Math.max(0, +e.target.value || 0);
  renderKeys();
});
$("fxKeys").addEventListener("click", e => { const d = e.target.closest("[data-kdel]"); if (d) { draft.keys.splice(+d.dataset.kdel, 1); renderKeys(); } });
$("btnAddKey").onclick = () => { const r = resolveScene("cur"); draft.keys.push({ src: "cur", name: r.name, levels: r.levels, fade: 5, hold: 10 }); renderKeys(); };
$("fxLoop").onchange = e => { draft.loop = e.target.checked; renderKeys(); };
$("btnNewFx").onclick = () => openEditor(null);
$("btnFxCancel").onclick = () => { draft = null; $("fxEditor").classList.add("hidden"); };
$("btnFxPreview").onclick = () => { draft.name = $("fxName").value.trim() || "Preview"; playEffect("preview", draft.name, customFn(draft), {}); };
$("btnFxSave").onclick = () => {
  if (!draft.keys.length) { msg("err", "Add at least one step"); return; }
  draft.name = $("fxName").value.trim() || `Effect ${state.custom.length + 1}`;
  if (draft.id) state.custom = state.custom.map(c => c.id === draft.id ? draft : c);
  else { draft.id = uid(); state.custom.push(draft); }
  save(); renderCustom(); $("fxEditor").classList.add("hidden");
  msg("ok", `Saved effect "${draft.name}"`); draft = null;
};

/* ===================== Day / night timeline ===================== */
const sch = state.schedule;
function acclPct() {
  if (!sch.accl.on || !sch.accl.startDate) return 100;
  const days = Math.max(0, Math.floor((Date.now() - new Date(sch.accl.startDate)) / 86400000));
  return Math.min(100, sch.accl.from + (100 - sch.accl.from) * days / sch.accl.days);
}
function schedOpts() {
  const m = moonPhase();
  return { intensity: sch.intensity * acclPct() / 100, moonFactor: sch.moonPhase ? 0.15 + 0.85 * m.illum : null };
}
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

function renderSchedule() {
  const opts = schedOpts();
  drawGraph($("graph"), sch.steps, { ...opts, now: nowMin() });
  const cur = stepAt(sch.steps, nowMin());
  $("nowStep").textContent = cur ? `Right now (${fmtMin(nowMin())}): ${cur.name}` : "";
  const { slots, error } = toSlots(sch.steps, opts);
  $("slotCount").textContent = `${slots.length} / ${MAX_SLOTS} slots`;
  $("slotCount").style.borderColor = error ? "var(--bad)" : "";
  $("uploadInfo").textContent = error || `${slots.length} slot(s) to upload, about ${Math.ceil((2 + MAX_SLOTS * 2 + 1) * state.gap / 1000)} s. Keep the phone near the light until it finishes.`;
  $("btnUpload").disabled = !!error;
  $("schedIntensity").value = sch.intensity; $("schedIntensityOut").textContent = sch.intensity + "%";
  $("moonPhase").checked = sch.moonPhase;
  const m = moonPhase();
  $("moonInfo").textContent = `Tonight: ${m.name}, ${Math.round(m.illum * 100)}% lit${sch.moonPhase ? ` → moonlight steps at ${Math.round(opts.moonFactor * 100)}%` : ""}. Re-upload every few days to follow the moon.`;
  $("acclOn").checked = sch.accl.on; $("acclFrom").value = sch.accl.from; $("acclDays").value = sch.accl.days;
  $("acclBox").classList.toggle("hidden", !sch.accl.on);
  $("acclInfo").textContent = sch.accl.on
    ? `Today: ${Math.round(acclPct())}% (started ${new Date(sch.accl.startDate).toLocaleDateString()}). Re-upload every few days to step it up.`
    : "";
  save();
}
function renderSteps() {
  const now = stepAt(sch.steps, nowMin());
  sch.steps = sortedSteps(sch.steps);
  $("steps").innerHTML = sch.steps.map((s, i) => `<div class="step${s === now ? " now" : ""}" data-s="${i}">
    <div class="top"><input type="time" step="300" data-sf="time" value="${s.time}">
      <select data-sf="src">${scenePicker(s.src || "p:" + s.name)}</select>
      <button class="small danger" data-sdel="${i}" aria-label="Remove step">✕</button></div>
    <div class="bot"><input type="range" min="0" max="100" data-sf="intensity" value="${s.intensity ?? 100}">
      <output>${s.intensity ?? 100}%</output>
      <label class="check"><input type="checkbox" data-sf="moon"${s.moon ? " checked" : ""}>🌙</label></div>
    ${swatch(s.levels)}</div>`).join("");
  renderSchedule();
}
$("steps").addEventListener("input", e => {
  if (e.target.dataset.sf !== "intensity") return;
  const s = sch.steps[+e.target.closest("[data-s]").dataset.s];
  s.intensity = +e.target.value; e.target.nextElementSibling.textContent = s.intensity + "%";
  renderSchedule();
});
$("steps").addEventListener("change", e => {
  const box = e.target.closest("[data-s]"); if (!box) return;
  const s = sch.steps[+box.dataset.s], f = e.target.dataset.sf;
  if (f === "time") s.time = e.target.value || s.time;
  if (f === "moon") s.moon = e.target.checked;
  if (f === "src") { const r = resolveScene(e.target.value); if (r) { s.src = e.target.value; s.name = r.name; s.levels = r.levels; } }
  if (f !== "intensity") renderSteps();
});
$("steps").addEventListener("click", e => {
  const d = e.target.closest("[data-sdel]"); if (!d) return;
  sch.steps.splice(+d.dataset.sdel, 1); renderSteps();
});
$("btnAddStep").onclick = () => {
  const last = sch.steps.length ? toMin(sortedSteps(sch.steps).at(-1).time) : 480;
  const r = resolveScene("cur");
  sch.steps.push({ time: fmtMin(last + 60), src: "cur", name: r.name, levels: r.levels, intensity: 100, moon: false });
  renderSteps();
};
$("template").innerHTML = TEMPLATES.map(t => `<option value="${t.id}"${t.id === sch.templateId ? " selected" : ""}>${t.name}</option>`).join("");
$("btnTemplate").onclick = () => {
  const t = TEMPLATES.find(x => x.id === $("template").value);
  if (sch.steps.length && !confirm(`Replace your steps with "${t.name}"?`)) return;
  sch.steps = t.make(); sch.templateId = t.id; renderSteps();
};
$("schedIntensity").addEventListener("input", e => { sch.intensity = +e.target.value; renderSchedule(); });
$("moonPhase").onchange = e => { sch.moonPhase = e.target.checked; renderSchedule(); };
$("acclOn").onchange = e => { sch.accl.on = e.target.checked; if (sch.accl.on && !sch.accl.startDate) sch.accl.startDate = new Date().toISOString(); if (!sch.accl.on) sch.accl.startDate = null; renderSchedule(); };
$("acclFrom").onchange = e => { sch.accl.from = +e.target.value; renderSchedule(); };
$("acclDays").onchange = e => { sch.accl.days = +e.target.value; renderSchedule(); };

/* Real sun */
$("sunPeak").innerHTML = ALL_PRESETS.filter(p => !["Night", "Sun & sky"].includes(p.group)).map(p => `<option${p.name === "Mixed" ? " selected" : ""}>${esc(p.name)}</option>`).join("");
$("lat").value = sch.lat ?? ""; $("lon").value = sch.lon ?? ""; $("sunOffset").value = sch.sunOffset;
function sunPreview() {
  const lat = parseFloat($("lat").value), lon = parseFloat($("lon").value);
  if (isNaN(lat) || isNaN(lon)) { $("sunInfo").textContent = "Enter your latitude/longitude or tap Use my location."; return null; }
  sch.lat = lat; sch.lon = lon; sch.sunOffset = +$("sunOffset").value; save();
  const t = sunTimes(new Date(), lat, lon);
  if (!t) { $("sunInfo").textContent = "No sunrise/sunset today at this location."; return null; }
  const off = sch.sunOffset;
  $("sunInfo").textContent = `Today: sunrise ${fmtMin(t.sunrise)}, sunset ${fmtMin(t.sunset)}` + (off ? ` → tank day ${fmtMin(t.sunrise + off)}–${fmtMin(t.sunset + off)}` : "") + ".";
  return { dawn: t.sunrise + off, dusk: t.sunset + off };
}
["lat", "lon", "sunOffset"].forEach(id => $(id).addEventListener("change", sunPreview));
$("btnLocate").onclick = () => {
  if (!navigator.geolocation) { msg("err", "Location isn't available in this browser", "Type your latitude/longitude instead."); return; }
  navigator.geolocation.getCurrentPosition(p => {
    $("lat").value = p.coords.latitude.toFixed(2); $("lon").value = p.coords.longitude.toFixed(2); sunPreview();
  }, err => msg("err", "Couldn't get your location", err.message + ". Type your latitude/longitude instead."));
};
$("btnSunTemplate").onclick = () => {
  const d = sunPreview(); if (!d) return;
  if (sch.steps.length && !confirm("Replace your steps with a timeline that follows today's sun?")) return;
  sch.steps = makeDay({ dawn: d.dawn, dusk: d.dusk, peak: $("sunPeak").value }); renderSteps();
};

/* Upload */
$("btnUpload").onclick = async () => {
  if (!ble.device) { msg("err", "Not connected", "Tap Connect first."); return; }
  const { slots, error } = toSlots(sch.steps, schedOpts());
  if (error) { msg("err", "Timeline too long", error); return; }
  if (engine.running) engine.stop(false);
  const frames = uploadFrames(slots), bar = $("uploadProg");
  bar.classList.remove("hidden"); bar.firstElementChild.style.width = "0";
  $("btnUpload").disabled = true;
  msg("busy", "Uploading timeline…", `${slots.length} slots, ${frames.length} commands. Keep the phone near the light.`);
  const ok = await sendAll(frames, (n, total) => { bar.firstElementChild.style.width = (100 * n / total) + "%"; });
  $("btnUpload").disabled = false;
  if (ok) {
    sch.lastUpload = { at: Date.now(), slots: slots.length }; sessionWindow = null; setMode("timeline");
    msg("ok", "Timeline uploaded and running", "The light now runs it by itself.");
  }
  setTimeout(() => bar.classList.add("hidden"), 1500);
  renderSchedule();
};
$("btnPreviewNow").onclick = () => {
  if (!ble.device) { msg("err", "Not connected", "Tap Connect first."); return; }
  if (engine.running) engine.stop(false);
  sendLevels(levelsAt(sch.steps, nowMin(), schedOpts()), true);
  msg("ok", "Showing the current step", "The light is now in manual mode; tap Upload & run or Run day/night timeline to go back.");
};

/* Simple on/off */
$("onTime").value = state.simple.onTime; $("offTime").value = state.simple.offTime; $("ramp").value = state.simple.ramp;
$("onTime").onchange = e => { state.simple.onTime = e.target.value || "00:00"; save(); };
$("offTime").onchange = e => { state.simple.offTime = e.target.value || "00:00"; save(); };
$("ramp").onchange = e => { state.simple.ramp = +e.target.value; save(); };
$("btnAllDay").onclick = () => { state.simple.onTime = state.simple.offTime = "00:00"; $("onTime").value = $("offTime").value = "00:00"; save(); };
$("btnSimpleSend").onclick = () => { sessionWindow = null; ensureManual(); msg("ok", "On/off times sent"); };

/* ===================== Connection & More ===================== */
$("btnConnect").onclick = async () => {
  const btn = $("btnConnect");
  btn.disabled = true;
  try {
    await connect($("showAll").checked);
    sessionWindow = null;
    $("devInfo").textContent = `Device: ${ble.device.name || "(no name)"}`;
    enqueue(P.clock(), "clock"); enqueue(P.afterClock(), "afterClock");
    enqueue(state.lightMode === "timeline" ? P.advancedMode() : P.simpleMode(), "mode");
  } catch (e) {
    const [t, d] = explain(e);
    msg("err", t, d);
    ble.onStatus("off", "Not connected");
    btn.textContent = ble.nextMethod > 1 && !ble.device ? `Connect (method ${ble.nextMethod})` : "Connect";
  } finally { btn.disabled = false; }
};
$("btnDisconnect").onclick = () => { if (engine.running) engine.stop(false); disconnect(); };
$("btnClock").onclick = () => { enqueue(P.clock(), "clock"); enqueue(P.afterClock(), "afterClock"); };
function setGap(v) {
  state.gap = ble.gap = Math.max(100, +v || 500); save();
  $("gap").value = state.gap;
  $("speed").value = [500, 250, 150].includes(state.gap) ? String(state.gap) : "";
  renderSchedule();
}
setGap(state.gap);
$("gap").onchange = e => setGap(e.target.value);
$("speed").onchange = e => { setGap(e.target.value); msg("ok", `Speed: one command every ${state.gap} ms`); };
$("keepAlive").checked = state.keepAlive;
$("keepAlive").onchange = e => { state.keepAlive = ble.keepAlive = e.target.checked; save(); };

/* ===================== Colour / channel-order check ===================== */
// Light one byte position at a time. The user says which colour they actually see,
// and we remember that colour lives at that position.
let checkTimer = null;
function showPosition(pos) {
  if (!ble.device) { msg("err", "Connect to the light first"); return false; }
  if (engine.running) engine.stop(false);
  enqueue(P.physicalOnly(pos, 40), "levels"); ensureManual(true);
  document.querySelectorAll("#chCheck .chk").forEach((r, i) => r.classList.toggle("on", i === pos));
  return true;
}
function renderCheck() {
  const map = getChannelMap();                       // map[logical] = position
  const seenAt = new Array(N); map.forEach((pos, l) => { seenAt[pos] = l; });
  $("chCheck").innerHTML = seenAt.map((l, pos) => `
    <div class="item chk" data-pos="${pos}">
      <button class="small" data-show="${pos}">Light #${pos + 1}</button>
      <span class="grow">I see:</span>
      <select data-pos="${pos}">${CHANNELS.map((c, i) => `<option value="${i}"${i === l ? " selected" : ""}>${esc(c.name)}</option>`).join("")}</select>
    </div>`).join("");
}
$("chCheck").onclick = e => { const b = e.target.closest("[data-show]"); if (b) { clearInterval(checkTimer); showPosition(+b.dataset.show); } };
$("chCheck").onchange = e => {
  const sel = e.target.closest("select[data-pos]"); if (!sel) return;
  const pos = +sel.dataset.pos, newL = +sel.value;
  const map = getChannelMap();
  const oldL = map.findIndex(p => p === pos), otherPos = map[newL];
  map[newL] = pos; map[oldL] = otherPos;              // swap so every colour keeps one position
  setChannelMap(map); state.channelMap = getChannelMap(); save();
  renderCheck(); showPosition(pos);
  log(`Channel map: ${state.channelMap.join(",")}`);
};
$("btnCheckAll").onclick = () => {
  clearInterval(checkTimer);
  let pos = 0;
  const step = () => {
    if (pos >= N) { clearInterval(checkTimer); msg("ok", "Check finished. Fix any that didn't match."); return; }
    if (!showPosition(pos)) { clearInterval(checkTimer); return; }
    msg("busy", `Showing LED position #${pos + 1}`, `Expected: ${CHANNELS[getChannelMap().indexOf(pos)].name}`);
    pos++;
  };
  step(); checkTimer = setInterval(step, 3000);
};
$("btnCheckDone").onclick = () => {
  clearInterval(checkTimer);
  document.querySelectorAll("#chCheck .chk").forEach(r => r.classList.remove("on"));
  msg("", "");
  if (ble.device) sendColours();
};
$("btnMapReset").onclick = () => {
  setChannelMap(null); state.channelMap = getChannelMap(); save(); renderCheck();
  if (ble.device) sendColours();
  msg("ok", "Channel order reset to default");
};
renderCheck();

let testTimer = null;
$("btnTest").onclick = () => {
  if (engine.running) engine.stop(false);
  clearInterval(testTimer);
  let i = 0;
  const step = () => {
    if (i >= N) { clearInterval(testTimer); log("Channel test finished"); msg("ok", "Channel test finished"); return; }
    const pcts = new Array(N).fill(0); pcts[i] = 20;
    msg("busy", `Channel test: ${CHANNELS[i].name}`, `${i + 1} of ${N}. Check this colour is lit.`);
    sendLevels(pcts, true); i++;
  };
  step(); testTimer = setInterval(step, 3000);
};
$("btnStop").onclick = () => { clearInterval(testTimer); msg("", ""); };
$("btnRaw").onclick = () => {
  const clean = $("raw").value.replace(/[^0-9a-f]/gi, "");
  if (!clean || clean.length % 2) { msg("err", "Raw hex must be whole bytes"); return; }
  const bytes = clean.match(/../g).map(h => parseInt(h, 16));
  enqueue(bytes.length < 12 ? frame(...bytes) : new Uint8Array(bytes));
};
$("btnClearLog").onclick = () => { logEl.textContent = ""; };
$("btnReset").onclick = () => {
  if (!confirm("Reset all settings on this phone? Scenes, effects and the timeline will be deleted. This can't be undone.")) return;
  localStorage.removeItem("reefLight.v2"); localStorage.removeItem("reefLight.v1"); location.reload();
};

/* Probe */
$("btnProbe").onclick = async () => {
  if (!ble.device) { msg("err", "Not connected", "Tap Connect first."); return; }
  if (engine.running) engine.stop(false);
  const out = $("probeOut"), btn = $("btnProbe"), res = $("probeResult");
  const steps = [...document.querySelectorAll("#probeSteps li")];
  const step = n => steps.forEach(li => { const s = +li.dataset.step; li.className = s < n ? "done" : s === n ? "now" : ""; });
  const result = (kind, title, body) => { res.className = "probe-result " + kind; res.innerHTML = `<b>${title}</b><p>${body}</p>`; };
  out.textContent = ""; $("probeDetails").classList.remove("hidden"); btn.disabled = true; btn.textContent = "Probing…";
  result("busy", "Probing…", "Keep the phone near the light.");
  msg("busy", "Probing the light…", "About 15 s.");
  try {
    const s = await probe(t => { out.textContent += t + "\n"; out.scrollTop = out.scrollHeight; }, 10000, step);
    step(4);
    if (s.received) {
      result("ok", `The light sent ${s.received} message(s) back.`,
        "This light may be able to report its state, which would let the app show what it's really doing. Tap <b>Copy details</b> and paste them here in the chat so we can decode them.");
      msg("ok", "The light replied!", "Copy the details and send them over.");
    } else {
      result("info", "The light didn't send anything back.",
        `That's expected: it's a receive-only light. ${s.readData ? "Some values could be read (see details), but they're probably fixed device info, not its current state." : "Nothing readable held any data either."} The app will keep showing the last thing it sent. Nothing on the light was changed.`);
      msg("", "");
    }
  } catch (e) {
    const [t, d] = explain(e); out.textContent += `Error: ${t} — ${d}\n`;
    result("err", "Probe failed: " + esc(t), esc(d) + " Nothing on the light was changed.");
    msg("err", "Probe failed: " + t, d);
  } finally {
    btn.disabled = false; btn.textContent = "Run probe again"; $("btnProbeCopy").classList.remove("hidden");
  }
};
$("btnProbeCopy").onclick = async () => {
  try { await navigator.clipboard.writeText($("probeOut").textContent); msg("ok", "Probe results copied"); }
  catch (_) {
    const r = document.createRange(); r.selectNodeContents($("probeOut"));
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    msg("busy", "Text selected", "Use Copy from the iPhone menu.");
  }
};

/* Backup */
$("btnExport").onclick = () => {
  saveState(state);
  $("backup").value = JSON.stringify({ app: "reef-light", version: 2, state }, null, 1);
  $("backup").classList.remove("hidden"); $("backupActions").classList.remove("hidden");
};
$("btnCopy").onclick = async () => {
  try { await navigator.clipboard.writeText($("backup").value); msg("ok", "Backup copied"); }
  catch (_) { $("backup").select(); msg("busy", "Select-all is on", "Use Copy from the iPhone menu."); }
};
$("btnImport").onclick = () => {
  const box = $("backup");
  if (box.classList.contains("hidden") || !box.value.trim()) {
    box.value = ""; box.classList.remove("hidden"); box.focus();
    msg("busy", "Paste your backup into the box, then tap Restore again"); return;
  }
  try {
    const data = JSON.parse(box.value);
    if (data.app !== "reef-light" || !data.state) throw new Error("This doesn't look like a Reef Light backup");
    if (!confirm("Replace all current settings with this backup?")) return;
    saveState(data.state); location.reload();
  } catch (e) { msg("err", "Couldn't restore", e.message); }
};

/* Tabs */
document.querySelector("nav.tabs").addEventListener("click", e => {
  const b = e.target.closest("[data-tab]"); if (!b) return;
  document.querySelectorAll("nav.tabs button").forEach(x => x.classList.toggle("on", x === b));
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.id === "tab-" + b.dataset.tab));
  if (b.dataset.tab === "schedule") renderSteps();
  window.scrollTo(0, 0);
});

/* Startup */
window.addEventListener("error", e => msg("err", "Page error", e.message));
window.addEventListener("unhandledrejection", e => { const [t, d] = explain(e.reason); msg("err", t, d); });
(async () => {
  const parts = [`Secure page: ${window.isSecureContext ? "yes" : "NO (needs https://)"}`];
  if (!navigator.bluetooth) {
    parts.push("Web Bluetooth: NOT available");
    $("noBt").classList.remove("hidden");
  } else {
    parts.push("Web Bluetooth: available");
    try { if (navigator.bluetooth.getAvailability) parts.push("Bluetooth: " + ((await navigator.bluetooth.getAvailability()) ? "on" : "OFF or not allowed")); } catch (_) {}
  }
  $("diag").textContent = parts.join(" · ");
})();
refresh(); renderScenes(); renderCustom(); renderMode(); renderSteps();
setInterval(() => { if ($("tab-schedule").classList.contains("on")) renderSchedule(); }, 60000);
window.reefLight = { state, P, toSlots, uploadFrames, engine };   // for debugging in the console
