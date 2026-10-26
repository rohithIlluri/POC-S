// Read-only access to the local server. Every number the interface shows comes through here.
// A request that hangs is cut off after 15 seconds, and one that fails to connect is tried once more, so a
// server that is restarting does not turn into a blank page.
const TIMEOUT_MS = 15000;

async function once(path) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(path, { cache: "no-store", signal: ctl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `the server answered ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function api(path) {
  try {
    return await once(path);
  } catch (e) {
    if (e.status) throw e; // the server answered; asking again will not change that
    await new Promise((r) => setTimeout(r, 600));
    try {
      return await once(path);
    } catch (e2) {
      if (e2.status) throw e2;
      const err = new Error("can't reach the vitals server on this computer");
      err.offline = true;
      throw err;
    }
  }
}

// A JSON write to the local server. The server hands out a token that must come back in a header; if the server
// was restarted the token is stale, so one refusal triggers a fresh token and one retry.
let token = null;
async function csrf() {
  if (token === null) token = (await once("/api/csrf")).token;
  return token;
}
export async function postJSON(path, body) {
  const send = async () => fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": await csrf() }, body: JSON.stringify(body) });
  let res;
  try {
    res = await send();
    if (res.status === 403) { token = null; res = await send(); }
  } catch (e) {
    throw new Error("can't reach the vitals server on this computer");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `the server answered ${res.status}`);
  return data;
}
