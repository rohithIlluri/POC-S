// The two-phone demo: both phones are real API clients in one page, and
// only the radio between them is simulated.
import { Phone, hooks, h, sleep } from './phone.js';

const logEl = document.getElementById('log');
function log(text, cls = '') {
  logEl.append(h('li', { class: cls }, text));
  logEl.scrollTop = logEl.scrollHeight;
}

const a = new Phone(document.getElementById('phone-a'), 'Phone 1', { name: 'Rohith' });
const b = new Phone(document.getElementById('phone-b'), 'Phone 2', { name: 'Maya' });

const distance = document.getElementById('distance');
const transport = document.getElementById('transport');
const tapBtn = document.getElementById('tap-btn');
const tapHint = document.getElementById('tap-hint');
const meetupBtn = document.getElementById('meetup-btn');
const propsBtn = document.getElementById('props-btn');
const attendees = [];

function describeDistance() {
  const cm = Number(distance.value);
  const label = cm <= 15 ? 'touching' : cm <= 50 ? 'close' : 'other room';
  document.getElementById('distance-label').textContent = `${cm} cm · ${label}`;
}
distance.addEventListener('input', describeDistance);
describeDistance();

function updateBridge() {
  tapBtn.disabled = !(a.ready && b.ready);
  tapHint.textContent = tapBtn.disabled ? 'Sign in on both phones first.' : 'Holds the two phones back to back.';
  meetupBtn.disabled = !a.ready;
  propsBtn.disabled = attendees.length === 0;
}

function renderAll() { a.render(); b.render(); }

hooks.log = log;
hooks.changed = async () => {
  await Promise.all([a.refreshGame(), b.refreshGame()]);
  renderAll();
  updateBridge();
};

// handshake runs both halves of a tap, as the two apps would.
async function handshake(x, y, m, { verbose = true } = {}) {
  const say = verbose ? log : () => {};
  const [sx, sy] = await Promise.all([x.startTap(), y.startTap()]);
  say('Fetched single-use nonces');
  say(`Swapped ephemeral keys ${sx.eph.slice(0, 6)}… ↔ ${sy.eph.slice(0, 6)}…`);
  const [cx, cy] = await Promise.all([x.claim(sx, sy, m), y.claim(sy, sx, m)]);
  say(`Signed claims: ${m.distance} cm, ${m.transport}`);
  const settle = (p) => p.then((r) => r, (e) => ({ status: 'error', code: e.code, message: e.message }));
  return Promise.all([settle(x.api('POST', '/v1/tap/claim', cx)), settle(y.api('POST', '/v1/tap/claim', cy))]);
}

tapBtn.addEventListener('click', async () => {
  tapBtn.disabled = true;
  logEl.replaceChildren();
  const m = { distance: Number(distance.value), transport: transport.value };
  try {
    const [ra, rb] = await handshake(a, b, m);
    a.result = ra;
    b.result = rb;
    a.tab = b.tab = 'tap';
    a.open = b.open = null;
    if (ra.status === 'matched') {
      log(`Matched: tap ${ra.receipt.tap_id}, receipt signed`, 'ok');
      a.buzz();
      b.buzz();
      renderAll();
      await Promise.all([a.refreshGame(ra.receipt.tap_id), b.refreshGame(ra.receipt.tap_id)]);
      if (a.game?.last?.event) log(`Outbreak: ${a.user.display_name} ${a.game.last.event.replace('_', ' ')}`, 'ok');
    } else {
      for (const [who, r] of [[a, ra], [b, rb]]) log(`${who.label}: ${r.code || r.status}`, 'bad');
      if (ra.status === 'expired') ra.code = 'expired';
      if (rb.status === 'expired') rb.code = 'expired';
    }
    renderAll();
  } finally {
    updateBridge();
  }
});

// The meetup: five people mingle and tap each other, then each taps Phone 1.
// Phone 2 stays home, so it keeps whatever side it had.
meetupBtn.addEventListener('click', async () => {
  meetupBtn.disabled = true;
  const names = ['Priya', 'Marcus', 'Lena', 'Diego', 'Sam'];
  const close = { distance: 5, transport: 'ble_ultrasonic' };
  log(`Meetup: ${names.length} people mingle, then each taps ${a.user.display_name}`);
  try {
    const guests = [];
    for (const name of names) {
      const guest = new Phone(null, name, {});
      await guest.onboard(name);
      for (const other of guests) await handshake(other, guest, close, { verbose: false });
      guests.push(guest);
    }
    for (const guest of guests) {
      const [r] = await handshake(a, guest, close, { verbose: false });
      if (r.status !== 'matched') log(`${guest.label} ↔ ${a.user.display_name}: ${r.code}`, 'bad');
    }
    attendees.push(...guests);
    // Events and Outbreak moves are played just after taps commit.
    for (let i = 0; i < 20; i++) {
      const { events } = await a.api('GET', '/v1/events');
      if (events.length) { log(`Event formed: ${events[0].name}`, 'ok'); break; }
      await sleep(150);
    }
    await a.refreshGame();
    const pp = a.game?.people;
    if (pp && a.game.playing) log(`${a.user.display_name} is ${a.game.me.state}. Their people: ${pp.zombie} zombie, ${pp.human} human, ${pp.immune} immune`, 'ok');
    a.result = null;
    a.tab = 'people';
    renderAll();
  } finally {
    updateBridge();
  }
});

propsBtn.addEventListener('click', async () => {
  propsBtn.disabled = true;
  try {
    let picks = 0;
    for (const guest of attendees) {
      const round = await guest.api('GET', '/v1/props/round');
      if (!round.unlocked) continue;
      for (const poll of round.polls.filter((p) => !p.answered)) {
        const o = poll.options[Math.floor(Math.random() * poll.options.length)];
        await guest.api('POST', '/v1/props/vote', { index: poll.index, pick: o.user_id });
        picks++;
      }
    }
    log(`${picks} anonymous Props picks`, 'ok');
    a.tab = b.tab = 'play';
    renderAll();
  } finally {
    updateBridge();
  }
});
