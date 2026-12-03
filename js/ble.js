/* Web Bluetooth connection + paced send queue. */
import { toHex, hex2, P } from "./protocol.js";

const uuid16 = n => `0000${n.toString(16).padStart(4, "0")}-0000-1000-8000-00805f9b34fb`;
const SVC_FFF0 = uuid16(0xfff0), SVC_FFE0 = uuid16(0xffe0);
const SERVICE_PAIRS = [[0xfff0, 0xfff2], [0xffe0, 0xffe1], [0xffe0, 0xffe3]].map(([s, c]) => [uuid16(s), uuid16(c)]);

/* Browsers accept different requestDevice options (Bluefy is stricter than
   Chrome). Each Connect tap uses one; a refusal moves to the next. The one
   that works is remembered. */
const PICK_METHODS = [
  { label: "light's service only",   opts: () => ({ filters: [{ services: [SVC_FFF0] }], optionalServices: [SVC_FFE0] }) },
  { label: "all devices + services", opts: () => ({ acceptAllDevices: true, optionalServices: [SVC_FFF0, SVC_FFE0] }) },
  { label: "names starting with B",  opts: () => ({ filters: [{ namePrefix: "B" }], optionalServices: [SVC_FFF0, SVC_FFE0] }) },
  { label: "all devices, plain",     opts: () => ({ acceptAllDevices: true }) },
];
const PICK_KEY = "reefLight.pickMethod";

let device = null, ch = null, connecting = null;
let pickMethod = +(localStorage.getItem(PICK_KEY) || 0) % PICK_METHODS.length;

export const ble = {
  gap: 500,
  onStatus: () => {},        // (kind: "ok"|"busy"|"off", text)
  onMessage: () => {},       // (kind: "ok"|"busy"|"err"|"", title, detail)
  onLog: () => {},
  onFamily: () => {},
  onDisconnect: () => {},
  get device() { return device; },
  get connected() { return !!(ch && device && device.gatt.connected); },
  get nextMethod() { return pickMethod + 1; },
  get pending() { return queue.length + (running ? 1 : 0); },
};
const log = t => ble.onLog(t);
const msg = (k, t, d = "") => { ble.onMessage(k, t, d); log((k === "err" ? "✗ " : "") + t + (d ? " — " + d : "")); };

export function explain(e) {
  if (e && e.name === "Refused") {
    return ["The browser refused connection method " + e.method,
      `It returned ${JSON.stringify(e.raw)}. Tap Connect again to try method ${e.nextMethod}.`];
  }
  if (!(e instanceof Error)) return ["Something went wrong", `Raw error: ${JSON.stringify(e)} (${typeof e})`];
  const m = e.message || String(e);
  const tail = e.method ? ` [method ${e.method}; next tap tries method ${e.nextMethod}]` : "";
  switch (e.name) {
    case "NotFoundError":
      return /cancel/i.test(m) ? ["No light chosen", "The picker was closed. Tap Connect and choose the light."]
        : ["No light found", "Is the light on, near the phone, and the WEEK AQUA app fully closed? (" + m + ")" + tail];
    case "NotAllowedError":   return ["Bluetooth permission blocked", "Allow Bluetooth for Bluefy in iPhone Settings → Bluefy, then reload. (" + m + ")"];
    case "SecurityError":     return ["Blocked by the browser", "The page must be opened over https://. (" + m + ")"];
    case "NetworkError":      return ["Couldn't connect to the light", "It may be connected to another app. Close the WEEK AQUA app and try again. (" + m + ")"];
    case "NotSupportedError": return ["Not supported by this browser", m];
    case "WrongDevice":       return ["Wrong device?", m];
    default:                  return ["Something went wrong", (e.name ? e.name + ": " : "") + m + tail];
  }
}

function withTimeout(p, ms, text) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(text), { name: "NetworkError" })), ms); })])
    .finally(() => clearTimeout(t));
}

async function pickDevice(showAll) {
  if (showAll && pickMethod === 0) pickMethod = 1;
  const m = PICK_METHODS[pickMethod];
  msg("busy", "Opening the Bluetooth picker…", `Method ${pickMethod + 1} of ${PICK_METHODS.length} (${m.label}). Choose your light.`);
  const slow = setTimeout(() => msg("busy", "Still waiting for the picker…",
    "If no list appeared, check Bluetooth is on and Bluefy may use it (iPhone Settings → Bluefy)."), 8000);
  try {
    const d = await navigator.bluetooth.requestDevice(m.opts());
    localStorage.setItem(PICK_KEY, pickMethod);
    if (device && device !== d && device.gatt.connected) device.gatt.disconnect();
    device = d; ch = null;
    device.addEventListener("gattserverdisconnected", () => {
      ch = null; ble.onStatus("off", "Disconnected"); ble.onDisconnect();
      msg("err", "Light disconnected", "Tap Connect to reconnect. Any change you make will also try to reconnect.");
    });
    detectFamily();
  } catch (e) {
    const cancelled = e && e.name === "NotFoundError" && /cancel/i.test(e.message || "");
    if (!cancelled) {
      e = (e instanceof Error) ? e : Object.assign(new Error(String(e)), { name: "Refused", raw: e });
      e.method = pickMethod + 1;
      pickMethod = (pickMethod + 1) % PICK_METHODS.length;
      e.nextMethod = pickMethod + 1;
    }
    throw e;
  } finally { clearTimeout(slow); }
}

async function detectFamily() {
  if (!device.watchAdvertisements) return;
  try {
    const ac = new AbortController();
    device.addEventListener("advertisementreceived", ev => {
      if (ac.signal.aborted) return;
      const ids = [...ev.manufacturerData.keys()];
      if (!ids.length) return;
      const code = hex2(ids[0] & 0xFF) + hex2(ids[0] >> 8);
      ble.onFamily(code);
      log(`Family code from advertisement: ${code}`);
      ac.abort();
    });
    await device.watchAdvertisements({ signal: ac.signal });
    setTimeout(() => ac.abort(), 8000);
  } catch (e) { log("Couldn't read family code (" + e.message + ")"); }
}

async function ensureConnected() {
  if (ble.connected) return ch;
  if (!device) throw Object.assign(new Error("Tap Connect first."), { name: "NotConnected" });
  if (connecting) return connecting;
  connecting = (async () => {
    ble.onStatus("busy", "Connecting…");
    msg("busy", `Connecting to ${device.name || "the light"}…`);
    const server = await withTimeout(device.gatt.connect(), 15000,
      "The light didn't answer in 15 s. Is the WEEK AQUA app still connected to it?");
    for (const [s, c] of SERVICE_PAIRS) {
      try { ch = await (await server.getPrimaryService(s)).getCharacteristic(c); log(`Using ${s.slice(4, 8)}/${c.slice(4, 8)}`); break; }
      catch (_) { /* try next */ }
    }
    if (!ch) {
      let found = "none";
      try { found = (await server.getPrimaryServices()).map(s => s.uuid.slice(4, 8)).join(", ") || "none"; } catch (_) {}
      device.gatt.disconnect();
      throw Object.assign(new Error(`This device has no FFF2 command channel (services: ${found}). It may not be the light.`), { name: "WrongDevice" });
    }
    ble.onStatus("ok", "Connected");
    msg("ok", `Connected to ${device.name || "the light"}`);
    return ch;
  })();
  try { return await connecting; } finally { connecting = null; }
}

export async function connect(showAll = false) {
  if (!navigator.bluetooth) throw Object.assign(new Error("This browser has no Web Bluetooth. Open the page in Bluefy."), { name: "NotSupportedError" });
  if (!device || showAll) await pickDevice(showAll);
  await ensureConnected();
}

export function disconnect() {
  clearQueue();
  if (device && device.gatt.connected) device.gatt.disconnect();
  ble.onStatus("off", "Disconnected");
}

/* Keep-alive: if nothing has been sent for a while, resend the clock (harmless)
   so the Bluetooth link doesn't go idle and drop. A dropped link means the next
   change has to reconnect first, which takes seconds. */
let lastWrite = 0;
ble.keepAlive = true;
setInterval(() => {
  if (!ble.keepAlive || !ble.connected || queue.length || running) return;
  if (document.visibilityState !== "visible") return;
  if (Date.now() - lastWrite > 12000) enqueue(P.clock(), "clock");
}, 4000);

async function writeFrame(bytes) {
  const wasConnected = ble.connected, t0 = performance.now();
  const c = await ensureConnected();
  if (!wasConnected) log(`Reconnected in ${Math.round(performance.now() - t0)} ms`);
  lastWrite = Date.now();
  if (c.properties.writeWithoutResponse && c.writeValueWithoutResponse) await c.writeValueWithoutResponse(bytes);
  else if (c.writeValueWithResponse) await c.writeValueWithResponse(bytes);
  else await c.writeValue(bytes);
  log("→ " + toHex(bytes));
}

/* Paced queue. A job with a key replaces a queued job with the same key, so
   slider drags and effects only send the newest value. */
const queue = [];
let running = false;
export function enqueue(bytes, key = null, done = null) {
  if (key) {
    const j = queue.find(q => q.key === key);
    if (j) { j.bytes = bytes; if (done) j.done.push(done); return; }
  }
  queue.push({ bytes, key, done: done ? [done] : [] });
  run();
}
export function clearQueue() { queue.splice(0).forEach(j => j.done.forEach(d => d(false))); }

async function run() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    try { await writeFrame(job.bytes); job.done.forEach(d => d(true)); }
    catch (e) {
      job.done.forEach(d => d(false));
      const [t, d] = e.name === "NotConnected" ? ["Not connected", "Tap Connect first."] : explain(e);
      msg("err", e.name === "NotConnected" ? t : "Couldn't send: " + t, d);
      ble.onStatus("off", device ? "Send failed" : "Not connected");
      clearQueue();
      break;
    }
    await new Promise(r => setTimeout(r, ble.gap));
  }
  running = false;
}

/* Read-only probe: lists every service/characteristic the browser lets us see,
   reads whatever is readable, listens for notifications, sends a harmless clock
   sync and reports anything the light sends back. Changes no settings. */
export async function probe(out, listenMs = 10000, step = () => {}) {
  const line = t => { out(t); log("probe: " + t); };
  const stats = { services: 0, readable: 0, readData: 0, listenable: 0, received: 0 };
  step(1);
  await ensureConnected();
  const server = device.gatt;
  let services = [];
  try { services = await server.getPrimaryServices(); }
  catch (e) { line(`Couldn't list services (${e.name}: ${e.message}); trying FFF0/FFE0 directly`); }
  if (!services.length) {
    for (const s of [SVC_FFF0, SVC_FFE0]) { try { services.push(await server.getPrimaryService(s)); } catch (_) {} }
  }
  line(`Device: ${device.name || "(no name)"} · ${services.length} service(s) visible`);
  stats.services = services.length;
  step(2);
  const listening = [];
  let received = 0;
  for (const svc of services) {
    line(`Service ${svc.uuid}`);
    let chars = [];
    try { chars = await svc.getCharacteristics(); } catch (e) { line(`  can't list characteristics: ${e.message}`); continue; }
    for (const c of chars) {
      const p = c.properties;
      const props = ["read", "write", "writeWithoutResponse", "notify", "indicate"].filter(k => p[k]).join(", ");
      line(`  Char ${c.uuid.slice(4, 8)}  [${props || "no properties"}]`);
      if (p.read) {
        stats.readable++;
        try {
          const v = await c.readValue();
          const bytes = new Uint8Array(v.buffer);
          const nonZero = bytes.some(b => b !== 0);
          const text = String.fromCharCode(...bytes).replace(/[^\x20-\x7e]/g, ".");
          line(`    read ${bytes.length} bytes${nonZero ? "" : " (all zero)"}: ${toHex(bytes.slice(0, 32))}${bytes.length > 32 ? " …" : ""}`);
          if (nonZero) stats.readData++;
          if (nonZero) line(`    as text: "${text.slice(0, 40)}"`);
        } catch (e) { line(`    read failed: ${e.name}: ${e.message}`); }
      }
      if (p.notify || p.indicate) {
        try {
          const handler = ev => { received++; line(`    ◀ ${c.uuid.slice(4, 8)} sent: ${toHex(new Uint8Array(ev.target.value.buffer))}`); };
          c.addEventListener("characteristicvaluechanged", handler);
          await c.startNotifications();
          listening.push([c, handler]); stats.listenable++;
          line(`    listening for notifications`);
        } catch (e) { line(`    couldn't listen: ${e.name}: ${e.message}`); }
      }
    }
  }
  step(3);
  line(`Sending clock sync (harmless), then listening ${listenMs / 1000} s…`);
  enqueue(P.clock()); enqueue(P.afterClock());
  await new Promise(r => setTimeout(r, listenMs));
  for (const [c, h] of listening) { try { await c.stopNotifications(); } catch (_) {} c.removeEventListener("characteristicvaluechanged", h); }
  line(received ? `Done: the light sent ${received} message(s).` : "Done: the light sent nothing back.");
  stats.received = received;
  return stats;
}

/* Send a list of frames in order; resolves true when all were written. */
export function sendAll(frames, onProgress = () => {}) {
  return new Promise(resolve => {
    let n = 0, ok = true;
    frames.forEach(f => enqueue(f, null, success => {
      ok = ok && success; n++; onProgress(n, frames.length);
      if (n === frames.length) resolve(ok);
    }));
    if (!frames.length) resolve(true);
  });
}
