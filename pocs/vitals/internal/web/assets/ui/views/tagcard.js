// "Tag a moment": the wearer says what happened, because the band cannot know. Coffee, a cigarette, a workout and a
// stressful call all move heart rate, and from the wrist they look alike. Tags sit beside the recording and never
// change it; over a few weeks they show how this person's heart answers each one.
import { data } from "../store.js";
import { h } from "../charts.js";
import { clock, localDay } from "../format.js";
import { chipRow, kindName, addTag, removeTag } from "../tags.js";

let host, msg, recent, summary, whenSel, note;
let painted = "";

const WHEN = [["0", "Just now"], ["15", "15 minutes ago"], ["30", "30 minutes ago"], ["60", "1 hour ago"], ["120", "2 hours ago"]];

export function mount(root) {
  host = root;
  host.classList.add("tagcard");
  host.append(h("h2", null, "Tag a moment"));
  host.append(h("p", "sub", "The band can't tell what raised your heart rate. Tag what you did, and over a few weeks this shows how your heart answers each one."));

  const controls = h("div", "tag-controls");
  const when = h("label", "tag-when");
  when.append("When ");
  whenSel = h("select");
  for (const [v, label] of WHEN) {
    const o = h("option", null, label);
    o.value = v;
    whenSel.append(o);
  }
  when.append(whenSel);
  note = h("input", "tag-note");
  note.type = "text";
  note.maxLength = 120;
  note.placeholder = "Note, if you like";
  note.setAttribute("aria-label", "Note");
  controls.append(when, note);

  msg = h("p", "tag-msg");
  msg.setAttribute("role", "status");
  recent = h("div", "tag-recent");
  summary = h("div", "tag-summary");
  host.append(chipRow(onPick), controls, msg, summary, recent);
  refresh(true);
}

export function tick() { refresh(false); }

async function onPick(kind, btn) {
  const mins = Number(whenSel.value);
  const start = Date.now() - mins * 60000;
  btn.disabled = true;
  try {
    await addTag({ start_ms: start, end_ms: start, kind, note: note.value.trim() });
    note.value = "";
    msg.textContent = `Tagged ${kindName(kind).toLowerCase()} at ${clock(start)}.`;
    await refresh(true);
  } catch (e) {
    msg.textContent = `Couldn't save the tag: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

// What the tag did, in a few words. A rise needs to be a few beats to count as one.
function response(e) {
  if (!e || !e.ok) return e && e.why ? e.why : "";
  const d = Math.round(e.delta);
  const t = `${Math.round(e.minutes_to_peak)} minutes in`;
  if (d >= 3) return `heart rate rose ${d} bpm, peaking ${t}`;
  if (d <= -3) return `heart rate fell ${-d} bpm`;
  return "heart rate barely changed";
}

async function refresh(force) {
  let tags, eff;
  try {
    const now = Date.now();
    [tags, eff] = await Promise.all([data.tags(now - 14 * 86400000, now + 3600000), data.tagEffects()]);
  } catch (e) {
    return; // the page's own status strip reports an unreachable server
  }
  const key = JSON.stringify([tags.tags.map((t) => t.id), eff.tags.map((t) => [t.id, t.ok, Math.round(t.delta)]), eff.kinds]);
  if (!force && key === painted) return;
  painted = key;
  const byId = new Map(eff.tags.map((e) => [e.id, e]));

  const kinds = eff.kinds.filter((k) => k.n >= 2);
  summary.replaceChildren();
  if (kinds.length) {
    summary.append(h("h3", null, "How your heart answered"));
    for (const k of kinds) {
      const d = Math.round(k.mean_delta);
      const what = d >= 3 ? `heart rate usually rose ${d} bpm, peaking ${Math.round(k.mean_minutes_to_peak)} minutes in` : d <= -3 ? `heart rate usually fell ${-d} bpm` : "heart rate barely changed";
      const row = h("p", "tag-kind");
      row.append(h("b", null, kindName(k.kind)), ` · ${k.n} tags · ${what}`);
      summary.append(row);
    }
    summary.append(h("p", "muted small", "Only tags with no other tag within 90 minutes are counted. A rise after a tag is not proof the tag caused it, and a few weeks of tags make this far more reliable than a few days."));
  }

  const list = tags.tags.slice().reverse().slice(0, 8);
  recent.replaceChildren();
  if (!list.length) {
    recent.append(h("p", "muted", "Nothing tagged yet."));
    return;
  }
  recent.append(h("h3", null, "Recent tags"));
  for (const t of list) {
    const row = h("div", "tag-row");
    const day = localDay(new Date(t.start_ms)) === localDay(new Date()) ? "" : `${new Date(t.start_ms).toLocaleDateString([], { weekday: "short" })} `;
    const text = h("span");
    text.append(h("b", null, `${day}${clock(t.start_ms)} ${kindName(t.kind)}`), t.note ? ` · ${t.note}` : "", response(byId.get(t.id)) ? ` · ${response(byId.get(t.id))}` : "");
    const rm = h("button", "btn quiet", "Remove");
    rm.type = "button";
    rm.setAttribute("aria-label", `Remove ${kindName(t.kind)} tag at ${clock(t.start_ms)}`);
    rm.addEventListener("click", async () => {
      rm.disabled = true;
      try { await removeTag(t.id); await refresh(true); } catch (e) { msg.textContent = `Couldn't remove it: ${e.message}`; rm.disabled = false; }
    });
    row.append(text, rm);
    recent.append(row);
  }
}
