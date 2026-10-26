// POST JSON to the local server. The token is read from the page once. If the
// server was restarted (it issues a new token) the refusal triggers one refresh
// and a retry, so recording never stalls silently.
let csrfToken = null;
// Tell the local server log what happened (button outcomes, script errors), so a
// problem in this browser can be read without the browser. Best effort, short text.
function report(event, message) {
  try {
    postJSON("/api/clientlog", { event, message: String(message || "") }).catch(() => {});
  } catch (e) {}
}
addEventListener("error", (e) => report("script_error", `${e.message} @ ${(e.filename || "").split("/").pop()}:${e.lineno}`));
addEventListener("unhandledrejection", (e) => report("unhandled_rejection", (e.reason && (e.reason.stack || e.reason.message)) || e.reason));
async function postJSON(path, body, opts) {
  if (csrfToken === null) csrfToken = document.querySelector('input[name="csrf"]').value;
  const send = () =>
    fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
      body: JSON.stringify(body),
      ...opts,
    });
  let res = await send();
  if (res.status === 403) {
    const t = await fetch("/api/csrf", { cache: "no-store" });
    if (t.ok) {
      csrfToken = (await t.json()).token;
      res = await send();
    }
  }
  return res;
}

function hexBytes(hex) {
  const out = new Uint8Array((hex || "").length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(2 * i, 2), 16);
  return out;
}

// Reassembles WHOOP frames from BLE notifications and validates both
// checksums; mirrors internal/whoopble (the Go side is the tested reference):
//   0xAA | len u16 LE | crc8(len) | body | crc32(body) u32 LE
class WhoopFrames {
  constructor() {
    this.buf = new Uint8Array(0);
  }
  static crc8(a, b) {
    let c = 0;
    for (const byte of [a, b]) {
      c ^= byte;
      for (let i = 0; i < 8; i++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
    }
    return c;
  }
  static crc32(bytes) {
    let c = ~0;
    for (const byte of bytes) {
      c ^= byte;
      for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  }
  push(chunk) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    merged.set(chunk, this.buf.length);
    let b = merged;
    const bodies = [];
    for (;;) {
      const start = b.indexOf(0xaa);
      if (start < 0) {
        b = new Uint8Array(0);
        break;
      }
      b = b.subarray(start);
      if (b.length < 4) break;
      const len = b[1] | (b[2] << 8);
      if (WhoopFrames.crc8(b[1], b[2]) !== b[3] || len < 5) {
        b = b.subarray(1);
        continue;
      }
      if (b.length < 4 + len) break;
      const body = b.subarray(4, len);
      const want = (b[len] | (b[len + 1] << 8) | (b[len + 2] << 16) | (b[len + 3] << 24)) >>> 0;
      if (WhoopFrames.crc32(body) !== want) {
        b = b.subarray(1);
        continue;
      }
      bodies.push(body.slice());
      b = b.subarray(4 + len);
    }
    this.buf = b.slice();
    return bodies;
  }
}

// Progressive enhancement only: every feature works without this file.


// Live heart rate from a Bluetooth strap via Web Bluetooth, using only the
// standard Heart Rate service (0x180D) — the same thing fitness apps read.
// The page records raw samples; the server does the maths (internal/hrv).
function setupStrap() {
  const $ = (id) => document.getElementById(id);
  const status = $("strap-status");
  const connectBtn = $("strap-connect");
  const restBtn = $("strap-rest");
  const workoutBtn = $("strap-workout");
  const disconnectBtn = $("strap-disconnect");
  const clockBtn = $("strap-clock");
  const syncBtn = $("strap-sync");
  const autoRow = $("strap-auto-row");
  const live = $("strap-live");
  const bpmEl = $("strap-bpm");
  const trace = $("strap-trace");
  const note = $("strap-note");
  // An explanation written to the note (like "workouts under a minute aren't saved")
  // is held for a few seconds; otherwise the once-a-second status text wipes it before it can be read.
  let holdNoteUntil = 0;
  const say = (text, ms = 6000) => {
    note.textContent = text;
    holdNoteUntil = Date.now() + ms;
  };
  const form = $("strap-form");
  if (!status || !form) return;

  if (!navigator.bluetooth) {
    status.textContent = "Not available in this browser";
    return;
  }
  status.textContent = "Not connected";
  connectBtn.hidden = false;

  const REST_SECONDS = 120;
  let device = null;
  let recent = []; // last ~2 min of bpm for the trace
  let sawRR = false;
  let rec = null; // { kind, hr: [], rr: [], start, timer }

  const show = (connected) => {
    connectBtn.hidden = connected;
    restBtn.hidden = workoutBtn.hidden = disconnectBtn.hidden = !connected;
    clockBtn.hidden = syncBtn.hidden = !connected || !whoopCmd;
    autoRow.hidden = clockBtn.hidden;
    live.hidden = !connected;
  };

  // Heart Rate Measurement (0x2A37): flags, bpm (uint8 or uint16), optional
  // energy expended (uint16), optional RR intervals (uint16, 1/1024 s).
  const parse = (dv) => {
    const flags = dv.getUint8(0);
    let i = 1;
    const bpm = flags & 0x01 ? dv.getUint16(i, true) : dv.getUint8(i);
    i += flags & 0x01 ? 2 : 1;
    if (flags & 0x08) i += 2;
    const rr = [];
    if (flags & 0x10) {
      for (; i + 1 < dv.byteLength; i += 2) rr.push((dv.getUint16(i, true) * 1000) / 1024);
    }
    return { bpm, rr };
  };

  const draw = () => {
    if (recent.length < 2) return;
    const lo = Math.min(...recent) - 2;
    const hi = Math.max(...recent) + 2;
    const step = 300 / (recent.length - 1);
    trace.setAttribute("d", recent.map((v, i) => `${i ? "L" : "M"}${(i * step).toFixed(1)} ${(((hi - v) / (hi - lo)) * 60).toFixed(1)}`).join(" "));
  };

  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const elapsed = () => (Date.now() - rec.start) / 1000;

  const describe = () => {
    if (Date.now() < holdNoteUntil) return;
    if (!rec) {
      note.textContent = sawRR
        ? "Beat-to-beat intervals detected — a resting check will also save HRV."
        : "Waiting for beat-to-beat data… if none arrives, a resting check saves heart rate only.";
      return;
    }
    if (rec.kind === "resting") {
      note.textContent = `Sit still and breathe normally · ${clock(Math.max(0, REST_SECONDS - elapsed()))} left · ${rec.rr.length} beats captured`;
    } else {
      note.textContent = `Workout recording · ${clock(elapsed())}`;
    }
  };

  // Every sample is also kept on this computer: batched every 5 s to the local
  // server, which stores it in the local database. Nothing leaves the machine.
  const outbox = [];
  let sending = false;
  const flushSamples = async () => {
    if (sending || outbox.length === 0) return;
    sending = true;
    const batch = outbox.splice(0, 2000);
    try {
      const res = await postJSON("/api/samples", { samples: batch }, { keepalive: true });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      outbox.unshift(...batch); // try again on the next tick
      if (outbox.length > 50000) outbox.splice(0, outbox.length - 50000);
    } finally {
      sending = false;
    }
  };
  setInterval(flushSamples, 5000);
  addEventListener("pagehide", flushSamples);

  const onSample = (bpm, rr, off = false) => {
    if (off) {
      // Off the wrist: record that (wear time is a metric) but never show or save a heart rate.
      outbox.push({ t: Date.now(), hr: 0, rr: [], off: true });
      bpmEl.textContent = "off";
      return;
    }
    if (rr.length) sawRR = true;
    if (bpm > 0) outbox.push({ t: Date.now(), hr: bpm, rr });
    if (bpm > 0) {
      bpmEl.textContent = bpm;
      recent.push(bpm);
      if (recent.length > 120) recent.shift();
      draw();
    }
    if (rec) {
      rec.hr.push(bpm);
      rec.rr.push(...rr);
    }
    describe();
  };

  const onMeasurement = (event) => {
    const { bpm, rr } = parse(event.target.value);
    onSample(bpm, rr);
  };

  // WHOOP 4.0 direct: the strap's own realtime stream (packet type 0x28)
  // carries heart rate plus up to four RR intervals per second.
  const card = $("strap");
  const whoop = {
    service: card.dataset.whoopService,
    cmd: card.dataset.whoopCmd,
    data: card.dataset.whoopData,
    cmdFrom: card.dataset.whoopCmdFrom,
    events: card.dataset.whoopEvents,
    on: hexBytes(card.dataset.whoopRtOn),
    off: hexBytes(card.dataset.whoopRtOff),
  };
  let whoopCmd = null;
  const frames = new WhoopFrames();

  // Raw capture of everything exchanged with a WHOOP, for protocol work:
  // "<ms>\t<channel>\t<hex>" lines, read by `vitals strap decode`.
  const captureBtn = $("strap-capture");
  let capture = [];
  let captureStart = 0;
  const toHex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, "0")).join("");
  const logRaw = (channel, u8) => {
    if (capture.length < 200000) capture.push(`${Date.now() - captureStart}\t${channel}\t${toHex(u8)}`);
  };
  const bytesOf = (dv) => new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
  // History download. The strap records on its own memory while nothing is
  // connected (a night with the computer off is still there in the morning).
  // The server runs the protocol and stores each burst BEFORE it hands back the
  // acknowledgement; this code only carries frames both ways. Acks are written
  // with response, like every command.
  let lastStrap = null; // { sec, wall }: a strap-clock reading paired with the wall clock
  const STRAP_CLOCK_VALID_FROM = 1577836800; // 2020-01-01: anything earlier is a strap that lost its time
  const clockHint = $("strap-clock-hint");
  let clockHintLocked = 0; // a verification message is shown until this time
  const updateClockHint = () => {
    if (Date.now() < clockHintLocked) return;
    if (!lastStrap) return void (clockHint.hidden = true);
    const bad = lastStrap.sec < STRAP_CLOCK_VALID_FROM;
    clockHint.hidden = !bad;
    clockHint.classList.remove("ok");
    if (bad) clockHint.textContent = "The strap's clock is not set (it reads 1971), so it is NOT saving heart-rate history: it logs \"RTC timestamp is invalid; not saving data to flash\". Autopilot sets it by itself while the band is connected; or press Set strap clock.";
  };
  let histActive = false;
  let histBusy = false;
  let lastHistoryAt = 0;
  const histQueue = [];
  const apiJSON = async (path, body) => {
    const res = await postJSON(path, body || {});
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `server said ${res.status}`);
    return data;
  };
  let histDone = null; // resolves the promise of the running download
  let lastSync = null; // { at, message, ok, packets, bursts, heart, dated }
  const endHistory = (message, result) => {
    report("sync_ended", message);
    histActive = false;
    histQueue.length = 0;
    syncBtn.disabled = false;
    syncBtn.textContent = "Sync history";
    status.textContent = message;
    lastSync = { at: Date.now(), message, ok: false, ...(result || {}) };
    const done = histDone;
    histDone = null;
    if (done) done(lastSync);
    renderAutopilot();
  };
  const pumpHistory = async () => {
    if (histBusy) return;
    histBusy = true;
    try {
      while (histActive && histQueue.length) {
        const bodies = histQueue.splice(0, 500);
        const out = await apiJSON("/api/history/frames", { bodies });
        for (const reply of out.replies) await writeCmd(hexBytes(reply));
        syncBtn.textContent = `Syncing… ${out.records} packets, ${out.heart_records || 0} heart-rate records`;
        if (out.done) {
          const hr = out.heart_records || 0;
          return endHistory(
            `History synced: ${out.records} packets in ${out.bursts} batches, ${hr} heart-rate record${hr === 1 ? "" : "s"}${hr === 0 ? " (the strap had none yet)" : ""}`,
            { ok: true, packets: out.records, bursts: out.bursts, heart: hr, dated: out.dated || 0 }
          );
        }
      }
    } catch (err) {
      endHistory(`History sync stopped: ${(err && err.message) || err}. Nothing was acknowledged for the batch that failed, so the strap still has it.`, { ok: false });
    } finally {
      histBusy = false;
    }
  };
  // One download, as a promise that resolves with the outcome when it ends.
  const syncNow = (why) =>
    new Promise((resolve) => {
      if (histActive) return resolve({ ok: false, message: "already syncing" });
      report("sync_attempt", why);
      histDone = resolve;
      syncBtn.disabled = true;
      syncBtn.textContent = "Syncing…";
      (async () => {
        try {
          histQueue.length = 0;
          histActive = true;
          lastHistoryAt = Date.now();
          const fresh = lastStrap && Date.now() - lastStrap.wall < 5000 ? lastStrap : null;
          const { frame } = await apiJSON("/api/history/start", fresh ? { strap_sec: fresh.sec, wall_ms: fresh.wall } : {});
          await writeCmd(hexBytes(frame));
          status.textContent = "Asking the strap for what it recorded…";
          report("sync_started", "start command written");
          // Give up if the strap goes quiet for 30 s.
          const watchdog = setInterval(() => {
            if (!histActive) return clearInterval(watchdog);
            if (Date.now() - lastHistoryAt > 30000) {
              clearInterval(watchdog);
              apiJSON("/api/history/abort").then((a) => writeCmd(hexBytes(a.frame))).catch(() => {});
              endHistory("The strap stopped sending history. Try again; nothing was lost.", { ok: false });
            }
          }, 2000);
        } catch (err) {
          report("sync_failed", `${err && err.name}: ${err && err.message}`);
          endHistory(`Couldn't start the history sync: ${(err && err.message) || err}`, { ok: false });
        }
      })();
    });
  syncBtn.addEventListener("click", () => {
    report("click", "Sync history");
    syncNow("button");
  });

  // Only on a click: ask the server for the SetClock frame (it holds the
  // tested builder) and write it to the strap. The answer lands in the capture.
  // Set the strap's clock and prove it took, using the strap's own clock in its next packets.
  // Resolves true when the strap now reads the right time.
  const setClockNow = async (why) => {
    report("clock_attempt", why);
    clockBtn.disabled = true;
    try {
      const res = await fetch(`/strap/clock-command?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error((await res.text().catch(() => "")).trim() || `server said ${res.status}`);
      await writeCmd(hexBytes((await res.text()).trim()));
      status.textContent = "Clock sent — checking that the strap took it…";
      // The strap's own clock rides on every realtime packet: wait for one that proves it.
      const sentAt = Date.now();
      clockHintLocked = sentAt + 15000;
      let ok = false;
      while (Date.now() - sentAt < 8000) {
        await new Promise((r) => setTimeout(r, 400));
        if (lastStrap && lastStrap.wall > sentAt && lastStrap.sec >= STRAP_CLOCK_VALID_FROM && Math.abs(lastStrap.sec - Date.now() / 1000) < 15) {
          ok = true;
          break;
        }
      }
      clockHint.hidden = false;
      clockHint.classList.toggle("ok", ok);
      if (ok) {
        status.textContent = "Strap clock set";
        clockHint.textContent = `Strap clock set: it now reads ${new Date(lastStrap.sec * 1000).toLocaleString()}. It will save heart-rate history from here on; sync it later with Sync history.`;
      } else {
        const reads = lastStrap ? new Date(lastStrap.sec * 1000).getUTCFullYear() : "nothing";
        status.textContent = "The strap did not take the clock";
        clockHint.textContent = `The strap still reads ${reads}: it did not accept the clock. Download the capture so it can be looked at.`;
      }
      clockHintLocked = Date.now() + 20000;
      report(ok ? "clock_verified" : "clock_not_taken", lastStrap ? `strap reads ${lastStrap.sec}` : "no live packet");
      return ok;
    } catch (err) {
      report("clock_failed", `${err && err.name}: ${err && err.message}`);
      status.textContent = `Couldn't set the clock: ${(err && err.message) || err}`;
      return false;
    } finally {
      clockBtn.disabled = false;
      renderAutopilot();
    }
  };
  clockBtn.addEventListener("click", () => {
    report("click", "Set strap clock");
    setClockNow("button");
  });

  // Autopilot. While the strap is connected: keep its clock right (a strap with an
  // invalid clock records NOTHING, so this is what makes recording happen at all),
  // and download what it recorded every 15 minutes. On by default, switchable, and
  // it only ever sends the clock and the history commands.
  const AUTO = Object.assign({ first: 7000, every: 20000, syncEvery: 15 * 60 * 1000, clockRetry: 10 * 60 * 1000, clockBadRetry: 30 * 1000, drift: 5 }, window.__autoConfig || {});
  const autoBox = $("strap-auto");
  const autoLine = $("strap-auto-status");
  let autopilotOn = true;
  try {
    autopilotOn = localStorage.getItem("vitals.autopilot") !== "off";
  } catch (e) {}
  autoBox.checked = autopilotOn;
  let autoBusy = false;
  let autoTimer = null;
  let autoFirst = null;
  let lastAutoSync = 0;
  let lastClockTry = 0;
  const strapDrift = () => (lastStrap ? lastStrap.sec - lastStrap.wall / 1000 : Infinity);
  const clockGood = () => !!lastStrap && lastStrap.sec >= STRAP_CLOCK_VALID_FROM && Math.abs(strapDrift()) <= AUTO.drift;
  // A clock that is badly wrong (unset, or off by more than a minute) makes the strap stamp what it records with the
  // wrong times, so it is retried every 30 seconds until it takes. A small drift can wait 10 minutes between tries.
  const clockRetryAfter = () => (!lastStrap || lastStrap.sec < STRAP_CLOCK_VALID_FROM || Math.abs(strapDrift()) > 60 ? AUTO.clockBadRetry : AUTO.clockRetry);
  const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function renderAutopilot() {
    announceClock();
    if (!autoLine) return;
    if (!autopilotOn) {
      autoLine.textContent = "Autopilot is off: set the clock and sync by hand.";
      return;
    }
    const parts = [];
    parts.push(!lastStrap ? "reading the strap's clock…" : clockGood() ? "clock correct" : "clock needs setting");
    if (lastSync) parts.push(lastSync.ok ? `last sync ${hhmm(lastSync.at)}: ${lastSync.heart} heart-rate record${lastSync.heart === 1 ? "" : "s"}` : `last sync ${hhmm(lastSync.at)} did not finish`);
    else parts.push("no sync yet");
    if (autoTimer && lastAutoSync) parts.push(`next sync about ${hhmm(lastAutoSync + AUTO.syncEvery)}`);
    autoLine.textContent = `Autopilot · ${parts.join(" · ")}`;
  }
  // The page shows the clock's state next to everything else; this is how it learns it.
  let clockAnnounced = "";
  function announceClock() {
    const drift = lastStrap ? Math.round(strapDrift()) : null;
    const state = !lastStrap ? "unknown" : clockGood() ? "ok" : "wrong";
    const key = `${state}:${state === "wrong" ? drift : ""}`;
    if (key === clockAnnounced) return;
    clockAnnounced = key;
    window.dispatchEvent(new CustomEvent("vitals:clock", { detail: { state, drift, valid: !!lastStrap && lastStrap.sec >= STRAP_CLOCK_VALID_FROM } }));
  }
  const autopilotTick = async () => {
    if (autoBusy || !autopilotOn || !whoopCmd || histActive) return renderAutopilot();
    if (!lastStrap || Date.now() - lastStrap.wall > 10000) return renderAutopilot(); // no fresh clock reading yet
    autoBusy = true;
    try {
      if (!clockGood() && Date.now() - lastClockTry > clockRetryAfter()) {
        lastClockTry = Date.now();
        report("autopilot", "the strap's clock is wrong: setting it");
        await setClockNow("auto");
      }
      if (clockGood() && Date.now() - lastAutoSync > AUTO.syncEvery) {
        lastAutoSync = Date.now();
        report("autopilot", "downloading the strap's history");
        await syncNow("auto");
      }
    } finally {
      autoBusy = false;
      renderAutopilot();
    }
  };
  const stopAutopilot = () => {
    clearTimeout(autoFirst);
    clearInterval(autoTimer);
    autoTimer = null;
  };
  const startAutopilot = () => {
    stopAutopilot();
    lastAutoSync = 0;
    lastClockTry = 0;
    autoFirst = setTimeout(autopilotTick, AUTO.first);
    autoTimer = setInterval(autopilotTick, AUTO.every);
    renderAutopilot();
  };
  autoBox.addEventListener("change", () => {
    autopilotOn = autoBox.checked;
    try {
      localStorage.setItem("vitals.autopilot", autopilotOn ? "on" : "off");
    } catch (e) {}
    report("autopilot_toggle", autopilotOn ? "on" : "off");
    renderAutopilot();
  });

  captureBtn.addEventListener("click", () => {
    const header = [
      "# vitals WHOOP capture v1",
      `# device: ${(device && device.name) || "unknown"}`,
      `# started: ${new Date(captureStart).toISOString()}`,
      "# summarise with: vitals strap decode <this file>",
    ];
    const blob = new Blob([header.concat(capture).join("\n") + "\n"], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `whoop-capture-${new Date(captureStart).toISOString().replace(/[:.]/g, "-")}.txt`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  const onWhoopData = (event) => {
    const raw = bytesOf(event.target.value);
    logRaw("data", raw);
    for (const body of frames.push(raw)) {
      // During a download, everything on the data channel except the live stream is part of the
      // history (heart records 0x2f, console logs 0x32, markers 0x31...): the strap's end marker
      // counts them all, so the server has to see them all.
      if (histActive && body[0] !== 0x28) {
        histQueue.push(toHex(body));
        lastHistoryAt = Date.now();
        pumpHistory();
        continue;
      }
      if (body[0] === 0x28 && body.length >= 6) {
        // The strap's own clock, read at the moment we received it: lets history stamped on an unset clock be dated.
        lastStrap = { sec: (body[2] | (body[3] << 8) | (body[4] << 16) | (body[5] << 24)) >>> 0, wall: Date.now() };
        updateClockHint();
      }
      if (body[0] !== 0x28 || body.length < 18) continue;
      const n = body[9];
      const rr = [];
      for (let i = 0; i < n && i < 4; i++) {
        const v = body[10 + 2 * i] | (body[11 + 2 * i] << 8);
        if (v >= 300 && v <= 2000) rr.push(v);
      }
      onSample(body[8], rr, body.length >= 20 && body[18] === 0);
    }
  };
  const writeCmd = (bytes) => {
    logRaw("write", bytes);
    // The official app writes every command with response; the strap never
    // answered our write-without-response in captures, so match it when we can.
    return whoopCmd.properties.write && whoopCmd.writeValueWithResponse
      ? whoopCmd.writeValueWithResponse(bytes)
      : whoopCmd.writeValue(bytes);
  };

  // Saving a session happens in the background, not with a form submit: a submit
  // reloads the page, and a reload closes the Bluetooth connection, which would
  // end the live recording every time a resting check or workout finished.
  const flashBanner = (text, level) => {
    const p = document.createElement("p");
    p.className = `flash flash-${level}`;
    p.textContent = text;
    p.setAttribute("role", "status");
    const main = document.querySelector("main");
    main.prepend(p);
    setTimeout(() => p.remove(), 15000);
  };
  const save = async () => {
    const f = form.elements;
    f.kind.value = rec.kind;
    f.hr.value = rec.hr.join(",");
    f.rr.value = rec.rr.map((v) => v.toFixed(1)).join(",");
    f.seconds.value = elapsed().toFixed(1);
    clearInterval(rec.timer);
    const body = new URLSearchParams(new FormData(form));
    stop();
    status.textContent = "Saving…";
    try {
      const res = await fetch(form.action, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
      if (!res.ok) throw new Error((await res.text()).trim() || `server said ${res.status}`);
      // The server answers with the dashboard and the result in its flash line; read just that text.
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      const flash = doc.querySelector(".flash");
      const text = flash ? flash.textContent.trim() : "Saved.";
      const bad = flash && flash.classList.contains("flash-watch");
      flashBanner(text, bad ? "watch" : "good");
    } catch (err) {
      flashBanner(`Couldn't save the session: ${(err && err.message) || err}`, "watch");
    } finally {
      status.textContent = device && device.gatt && device.gatt.connected ? `Connected · ${device.name || "strap"}` : "Not connected";
    }
  };

  const stop = () => {
    if (!rec) return;
    clearInterval(rec.timer);
    rec = null;
    restBtn.textContent = "Resting check · 2 min";
    workoutBtn.textContent = "Start workout";
    restBtn.classList.remove("recording");
    workoutBtn.classList.remove("recording");
    restBtn.disabled = workoutBtn.disabled = false;
    describe();
  };

  const start = (kind) => {
    rec = { kind, hr: [], rr: [], start: Date.now() };
    rec.timer = setInterval(() => {
      describe();
      if (kind === "resting" && elapsed() >= REST_SECONDS) save();
    }, 1000);
    const btn = kind === "resting" ? restBtn : workoutBtn;
    btn.classList.add("recording");
    btn.textContent = kind === "resting" ? "Cancel check" : "Stop & save workout";
    (kind === "resting" ? workoutBtn : restBtn).disabled = true;
    describe();
  };

  restBtn.addEventListener("click", () => (rec ? stop() : start("resting")));
  workoutBtn.addEventListener("click", () => {
    if (!rec) return start("workout");
    if (elapsed() < 60) {
      say("Workouts under a minute aren't saved — keep going or press again after 1:00.");
      return;
    }
    save();
  });

  // Prefer the WHOOP's own realtime stream (no app or membership needed);
  // fall back to the standard Heart Rate service for any other strap, or a
  // WHOOP with broadcast already on.
  const connectWhoop = async (server) => {
    const svc = await server.getPrimaryService(whoop.service);
    whoopCmd = await svc.getCharacteristic(whoop.cmd);
    const data = await svc.getCharacteristic(whoop.data);
    capture = [];
    captureStart = Date.now();
    data.addEventListener("characteristicvaluechanged", onWhoopData);
    await data.startNotifications();
    // Listen (only) on the strap's other two channels so captures are complete.
    for (const [name, uuid] of [["cmd", whoop.cmdFrom], ["events", whoop.events]]) {
      try {
        const ch = await svc.getCharacteristic(uuid);
        ch.addEventListener("characteristicvaluechanged", (e) => logRaw(name, bytesOf(e.target.value)));
        await ch.startNotifications();
      } catch {
        // Not every firmware exposes both; the capture just won't include it.
      }
    }
    await writeCmd(whoop.on);
    captureBtn.hidden = false;
  };
  const connectStandard = async (server) => {
    const service = await server.getPrimaryService("heart_rate");
    const ch = await service.getCharacteristic("heart_rate_measurement");
    ch.addEventListener("characteristicvaluechanged", onMeasurement);
    await ch.startNotifications();
  };

  connectBtn.addEventListener("click", async () => {
    report("click", "Connect strap");
    try {
      status.textContent = "Choose your strap…";
      device = await navigator.bluetooth.requestDevice({
        filters: [{ services: ["heart_rate"] }, { namePrefix: "WHOOP" }],
        optionalServices: ["heart_rate", whoop.service],
      });
      device.addEventListener("gattserverdisconnected", () => {
        stopAutopilot();
        flushSamples();
        whoopCmd = null;
        captureBtn.hidden = capture.length === 0;
        stop();
        show(false);
        status.textContent = "Disconnected";
      });
      status.textContent = "Connecting…";
      const server = await device.gatt.connect();
      let mode = "heart-rate broadcast";
      try {
        await connectWhoop(server);
        mode = "WHOOP direct";
      } catch {
        whoopCmd = null;
        await connectStandard(server);
      }
      status.textContent = `Connected · ${device.name || "heart-rate strap"} · ${mode}`;
      report("connected", `${device.name || "?"} · ${mode}`);
      if (whoopCmd) startAutopilot();
      recent = [];
      show(true);
      describe();
    } catch (err) {
      report("connect_failed", `${err && err.name}: ${err && err.message}`);
      show(false);
      status.textContent =
        err && err.name === "NotFoundError"
          ? "No strap chosen — is it charged, nearby, and the WHOOP app closed?"
          : `Couldn't connect: ${(err && err.message) || err}`;
    }
  });

  disconnectBtn.addEventListener("click", async () => {
    stopAutopilot();
    stop();
    if (whoopCmd) {
      // Stop the realtime stream so the strap goes back to normal battery use.
      await writeCmd(whoop.off).catch(() => {});
      whoopCmd = null;
    }
    if (device && device.gatt.connected) device.gatt.disconnect();
    show(false);
    status.textContent = "Not connected";
  });
}

// The page is parsed before this deferred script runs.
setupStrap();
