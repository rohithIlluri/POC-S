// The phone UI shared by the app (index.html) and the two-phone demo
// (demo.html). Each page sets hooks for what happens around a phone.
import * as P from './protocol.js';

export { P };

// Where demo phones stand: the Gateway Arch. Geohash 7 (about 150 m) is all
// the location that ever leaves a phone.
export const PLACE = P.geohash(38.6247, -90.1848, 7);

export const hooks = {
  log() {},
  changed() {}, // the phone signed in, signed out or changed something others may see
};

export const REASONS = {
  too_far: 'Too far apart. Hold the phones together.',
  clock_mismatch: "This phone's clock is off. Try again.",
  timing_mismatch: 'The phones measured at different moments. Try again.',
  location_mismatch: 'The phones reported different places.',
  claims_disagree: 'The phones heard different handshakes. Try again.',
  blocked: "You can't tap this person.",
  frozen: 'Tapping is paused on this account.',
  rate_limited: "That's a lot of taps for one hour.",
  nonce_expired: 'That took too long. Try again.',
  self_tap: 'Both phones are the same account.',
  expired: "The other phone didn't answer.",
};

// The side the other person ends up on after a move, as seen from yours.
const PEER_SIDE = { patient_zero: 'zombie', bit: 'zombie', bitten: 'zombie', cured: 'immune', cured_by: 'immune' };

export const SIDES = { human: 'Human', zombie: 'Zombie', immune: 'Immune' };

const ICONS = {
  tap: 'M8 12a4 4 0 1 1 8 0M5 12a7 7 0 1 1 14 0M12 12v8',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M21 20c0-2.6-1.6-4.8-4-5.6',
  play: 'M12 3v3M12 18v3M3 12h3M18 12h3M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  you: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21c0-3.9 3.1-7 7-7s7 3.1 7 7',
};

// h builds DOM nodes; text always goes through textContent, never innerHTML.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export const initial = (name) => (name || '?').slice(0, 1).toUpperCase();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function timeLeft(iso) {
  const ms = new Date(iso) - Date.now();
  const d = Math.floor(ms / 864e5);
  const hr = Math.floor((ms % 864e5) / 36e5);
  return d > 0 ? `${d}d ${hr}h` : `${hr}h ${Math.floor((ms % 36e5) / 6e4)}m`;
}

const log = (text, cls = '') => hooks.log(text, cls);

export class ApiError extends Error {
  constructor(status, code, msg) { super(msg); this.status = status; this.code = code; }
}

// moveText says what a tap did to you in Outbreak, from your side. Odd
// fragments are drawn in your side's colour.
export function moveText(g) {
  const who = g.last?.other || 'them';
  switch (g.last?.event) {
    case 'patient_zero': return ["You're ", 'patient zero', `. You bit ${who}.`];
    case 'bit': return ['You ', 'bit', ` ${who}.`];
    case 'bitten': return [`${who} bit you. You're a `, 'zombie', ' now.'];
    case 'cured': return ['You ', 'cured', ` ${who}.`];
    case 'cured_by': return [`${who} cured you. You're `, 'immune', ' now.'];
    case 'immune': return ["You're ", 'immune', '. Go cure zombies.'];
  }
  if (g.me.state === 'zombie') return ['Both zombies. Find a human.'];
  if (g.me.state === 'immune') return ['Already immune. Find a zombie.'];
  return [`${g.me.allies} of ${g.me.allies_needed} toward immunity.`];
}

export class Phone {
  constructor(root, label, defaults) {
    Object.assign(this, { root, label, defaults, tab: 'tap', token: '', user: null, game: null, open: null, place: PLACE });
    this.render();
  }

  get ready() { return Boolean(this.deviceId); }

  async api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.token && { Authorization: `Bearer ${this.token}` }) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.code || 'error', data.error || res.statusText);
    return data;
  }

  // onboard makes an account: a name and this phone's device key. No phone
  // number, no email, no password.
  async onboard(name) {
    this.key = await P.generateDeviceKey();
    const { token, user, device_id } = await this.api('POST', '/v1/accounts', {
      display_name: name, public_key: this.key.publicKey, attestation: 'dev:web', platform: 'web',
    });
    Object.assign(this, { token, user, deviceId: device_id });
  }

  async startTap() {
    const { nonce } = await this.api('POST', '/v1/tap/nonce', { device_id: this.deviceId });
    return { nonce, fetchedAt: performance.now(), eph: await P.generateEphemeral() };
  }

  async claim(mine, peer, m) {
    const claim = {
      device_id: this.deviceId, nonce: mine.nonce, peer_nonce: peer.nonce,
      eph_pub: mine.eph, peer_eph_pub: peer.eph, distance_cm: m.distance,
      elapsed_ms: Math.round(performance.now() - mine.fetchedAt), geohash: m.geohash || this.place, transport: m.transport,
    };
    return { claim, signature: await P.sign(this.key.privateKey, P.canonical(claim)) };
  }

  // refreshGame loads this week's Outbreak state. With tapId it waits for
  // the server's event worker to play that tap first (it runs just after
  // the tap commits).
  async refreshGame(tapId) {
    if (!this.ready) return;
    for (let i = 0; i < 20; i++) {
      this.game = await this.api('GET', '/v1/game');
      if (!tapId || this.game.last?.tap_id === tapId || !this.game.playing) break;
      await sleep(100);
    }
    this.paintSide();
  }

  get side() { return this.game?.playing ? this.game.me.state : ''; }

  paintSide() {
    if (!this.root) return;
    this.root.dataset.side = this.side;
    const el = this.root.querySelector('.side');
    if (el) el.replaceChildren(...this.sideLabel());
  }

  sideLabel() {
    if (!this.user) return ['Not signed in'];
    if (!this.side) return [this.user.display_name];
    return [h('i', { class: 'dot' }), SIDES[this.side]];
  }

  buzz() {
    if (!this.root) return;
    this.root.classList.remove('buzz');
    void this.root.offsetWidth;
    this.root.classList.add('buzz');
    navigator.vibrate?.([60, 80, 60]); // the two-pulse signature, where supported
  }

  // ---- rendering ----

  render() {
    if (!this.root) return;
    const screen = h('div', { class: 'screen' });
    this.root.replaceChildren(this.statusBar(), screen);
    this.root.dataset.side = this.side;
    if (!this.ready) return this.renderOnboarding(screen);
    const views = { tap: this.renderTap, people: this.renderPeople, play: this.renderPlay, you: this.renderYou };
    Promise.resolve(views[this.tab].call(this, screen)).catch((e) => screen.append(h('p', { class: 'empty' }, e.message)));
    const tabs = h('nav', { class: 'tabs', role: 'tablist', style: `--n:${this.tabList().length}` });
    for (const [id, name] of this.tabList()) {
      tabs.append(h('button', {
        role: 'tab', 'aria-selected': String(this.tab === id),
        onclick: () => { this.tab = id; this.open = null; this.render(); },
      }, icon(id), name));
    }
    this.root.append(tabs);
  }

  statusBar() {
    return h('div', { class: 'status' }, h('span', {}, this.label), h('span', { class: 'side' }, ...this.sideLabel()));
  }

  tabList() { return [['tap', 'Tap'], ['people', 'People'], ['play', 'Play'], ['you', 'You']]; }

  renderOnboarding(screen) {
    const name = h('input', { class: 'text', value: this.defaults.name, maxlength: '40', 'aria-label': 'Name', placeholder: 'Name' });
    const err = h('p', { class: 'small' });
    const go = h('button', {
      class: 'go',
      onclick: async () => {
        go.disabled = true;
        try {
          await this.onboard(name.value.trim());
          log(`${this.user.display_name} signed in`, 'ok');
          await this.refreshGame();
          hooks.changed(this);
        } catch (e) {
          err.textContent = e.message;
          go.disabled = false;
        }
      },
    }, 'Continue');
    screen.append(
      h('div', { class: 'wordmark' }, 'Tap'),
      h('p', { class: 'sub' }, "You can't follow anyone. You have to meet them."),
      name, go,
      h('p', { class: 'small center' }, 'Just a name. No phone number, no email.'),
      err,
    );
  }

  renderTap(screen) {
    const r = this.result;
    if (!r) {
      screen.append(
        h('div', { class: 'ring-wrap' }, h('div', { class: 'ring' }, 'Hold phones together')),
        this.side && h('p', { class: 'move' }, ...this.idleLine()),
      );
      return;
    }
    if (r.status !== 'matched') {
      screen.append(
        h('div', { class: 'ring-wrap' }, h('div', { class: 'ring fail' }, 'No tap')),
        h('p', { class: 'center sub' }, REASONS[r.code] || r.message || 'Try again.'),
      );
      return;
    }
    const played = this.game?.playing && this.game.last?.tap_id === r.receipt.tap_id;
    screen.append(
      h('div', { class: 'ring-wrap' }, h('div', { class: 'ring done' },
        h('div', {}, h('div', { class: 'avatar big', 'data-side': played ? PEER_SIDE[this.game.last.event] || this.game.me.state : '' }, initial(r.peer.display_name)),
          r.peer.display_name))),
      h('p', { class: 'center sub' }, r.tap_count > 1 ? `Tap ${r.tap_count} together` : 'First tap. Met in person.'),
      played ? h('p', { class: 'move fade' }, ...this.styled(moveText(this.game))) : h('p', { class: 'move' }),
    );
    if (this.open === 'note') {
      const note = h('input', { class: 'text', placeholder: 'Only you see this', maxlength: '500', 'aria-label': 'Private note' });
      screen.append(h('div', { class: 'note-row' }, note, h('button', {
        onclick: async () => {
          await this.api('PUT', `/v1/people/${r.peer.user_id}/note`, { text: note.value });
          this.open = null;
          this.render();
        },
      }, 'Save')));
      note.focus();
    } else {
      screen.append(h('p', { class: 'center' }, h('button', { class: 'link', onclick: () => { this.open = 'note'; this.render(); } }, 'Add a private note')));
    }
  }

  idleLine() {
    const left = this.game.me.allies_needed - this.game.me.allies;
    return this.styled({
      zombie: ['Tap a human to ', 'bite', ' them.'],
      immune: ['Tap a zombie to ', 'cure', ' them.'],
    }[this.side] || [`Tap ${left} more ${left === 1 ? 'human' : 'humans'} to go `, 'immune', '.']);
  }

  // styled colours every odd fragment in the phone's side colour.
  styled(parts) { return parts.map((p, i) => (i % 2 ? h('span', {}, p) : p)); }

  async renderPeople(screen) {
    const [{ groups, total }, { events }] = await Promise.all([this.api('GET', '/v1/people'), this.api('GET', '/v1/events')]);
    if (!total) return screen.append(h('p', { class: 'empty' }, 'Your first tap is waiting.'));
    screen.append(h('h2', {}, `${total} ${total === 1 ? 'person' : 'people'}`), h('p', { class: 'sub' }, 'Everyone here, you met in person.'));
    const byId = Object.fromEntries(events.map((e) => [e.id, e]));
    for (const g of groups) {
      const ev = byId[g.event_id];
      const head = h('div', { class: 'section' }, h('span', {}, g.title));
      if (ev) head.append(h('button', { class: 'link', onclick: () => { this.open = this.open === ev.id ? null : ev.id; this.render(); } }, this.open === ev.id ? 'Close' : 'Recap'));
      screen.append(head);
      if (ev && this.open === ev.id) screen.append(this.recap(ev));
      for (const p of g.people) {
        const met = new Date(p.met_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        const key = `p:${p.user_id}`;
        screen.append(h('div', { class: 'row' },
          h('div', { class: 'avatar', 'data-side': p.game || '', title: SIDES[p.game] || '' }, initial(p.display_name)),
          h('div', { class: 'body' },
            h('div', { class: 'name' }, p.display_name),
            h('div', { class: 'meta' }, p.note ? `“${p.note}”` : `${met} · ${p.tap_count} ${p.tap_count === 1 ? 'tap' : 'taps'}`)),
          h('button', { class: 'more-btn', 'aria-label': `Options for ${p.display_name}`, onclick: () => { this.open = this.open === key ? null : key; this.render(); } }, '…')));
        if (this.open === key) {
          screen.append(h('div', { class: 'row-actions' },
            h('button', { class: 'link', onclick: () => this.act('DELETE', `/v1/people/${p.user_id}`, null, `${this.user.display_name} removed ${p.display_name}`) }, 'Remove'),
            h('button', { class: 'link danger', onclick: () => this.act('POST', '/v1/blocks', { user_id: p.user_id }, `${this.user.display_name} blocked ${p.display_name}`) }, 'Block')));
        }
      }
    }
  }

  recap(ev) {
    const box = h('div', {});
    if (!ev.named) {
      const input = h('input', { class: 'text', placeholder: 'Name this event', maxlength: '60', 'aria-label': 'Event name' });
      box.append(h('div', { class: 'note-row' }, input, h('button', {
        onclick: () => input.value.trim() && this.act('PUT', `/v1/events/${ev.id}`, { name: input.value.trim() }, `${this.user.display_name} named the event “${input.value.trim()}”`),
      }, 'Save')));
    }
    box.append(h('img', { class: 'card-img', alt: `Recap: met ${ev.people_met} people at ${ev.name}`, src: `${ev.recap_image}?token=${encodeURIComponent(this.token)}&v=${ev.tap_count}${ev.named ? 'n' : ''}` }));
    return box;
  }

  async act(method, path, body, message) {
    await this.api(method, path, body);
    log(message);
    this.open = null;
    await this.refreshGame();
    hooks.changed(this);
  }

  async renderPlay(screen) {
    await this.refreshGame();
    const g = this.game;
    screen.append(this.renderOutbreak(g));
    await this.renderProps(screen);
  }

  renderOutbreak(g) {
    const box = h('div', {});
    if (!g.playing) {
      box.append(
        h('div', { class: 'hero' }, h('p', { class: 'state' }, 'Sitting out'), h('p', { class: 'sub' }, 'Outbreak is off. Turn it on under You.')),
      );
      return box;
    }
    const m = g.me;
    const sub = {
      zombie: m.patient_zero && !g.turned_by ? 'Patient zero. It started with you.' : g.turned_by ? `Bitten by ${g.turned_by}` : 'Find a human.',
      immune: 'Tap a zombie to cure them.',
      human: `Tap ${m.allies_needed} humans to go immune.`,
    }[m.state];
    box.append(
      h('div', { class: 'hero' }, h('p', { class: 'small' }, `Outbreak · ends in ${timeLeft(g.ends_at)}`), h('p', { class: 'state' }, SIDES[m.state]), h('p', { class: 'sub' }, sub)),
      h('div', { class: 'stats' },
        h('div', {}, h('b', {}, m.bites), h('span', {}, 'Bites')),
        h('div', {}, h('b', {}, m.cures), h('span', {}, 'Cures')),
        h('div', {}, h('b', {}, `${m.allies}/${m.allies_needed}`), h('span', {}, 'Immunity'))),
    );
    const pp = g.people;
    const n = pp.human + pp.zombie + pp.immune;
    if (n) {
      const seg = (k) => pp[k] > 0 && h('i', { style: `flex:${pp[k]};--c:var(--${k})` });
      box.append(
        h('div', { class: 'section' }, h('span', {}, 'Your people')),
        h('div', { class: 'bar', role: 'img', 'aria-label': `${pp.human} human, ${pp.zombie} zombie, ${pp.immune} immune` }, seg('human'), seg('zombie'), seg('immune')),
        h('div', { class: 'legend' }, ['human', 'zombie', 'immune'].map((k) => h('span', {}, h('i', { class: 'dot', style: `--c:var(--${k})` }), `${pp[k]} ${k}`))),
      );
    }
    box.append(
      h('div', { class: 'section' }, h('span', {}, 'How it works')),
      h('ul', { class: 'rules' },
        h('li', {}, h('i', { class: 'dot', style: '--c:var(--zombie)' }), h('span', {}, h('b', {}, 'Zombies'), ' tap a human to turn them.')),
        h('li', {}, h('i', { class: 'dot', style: '--c:var(--human)' }), h('span', {}, h('b', {}, 'Humans'), ` tap ${m.allies_needed} humans to go immune.`)),
        h('li', {}, h('i', { class: 'dot', style: '--c:var(--immune)' }), h('span', {}, h('b', {}, 'Immune'), ' tap a zombie to cure them. The cured are immune too.'))),
      h('p', { class: 'small' }, 'New outbreak every Monday. The first tap in each area starts it.'),
    );
    return box;
  }

  async renderProps(screen) {
    const round = await this.api('GET', '/v1/props/round');
    screen.append(h('div', { class: 'section' }, h('span', {}, 'Props'), round.unlocked && h('span', {}, `${round.polls.filter((p) => p.answered).length}/${round.polls.length}`)));
    if (!round.unlocked) {
      screen.append(h('p', { class: 'small' }, `Anonymous compliments from people you've met. Unlocks at ${round.unlocks_at} people, you have ${round.connections}.`));
      return;
    }
    const poll = round.polls.find((p) => !p.answered);
    if (poll) {
      const answer = async (pick) => {
        await this.api('POST', '/v1/props/vote', { index: poll.index, pick });
        if (pick) log(`${this.user.display_name} sent Props (anonymous)`);
        this.render();
      };
      screen.append(h('div', { class: 'poll' },
        h('div', { class: 'q' }, poll.prompt),
        h('div', { class: 'opts' },
          poll.options.map((o) => h('button', { onclick: () => answer(o.user_id) }, o.display_name)),
          h('button', { class: 'skip', onclick: () => answer('') }, 'Skip'))));
    }
    const [{ picks }, card] = await Promise.all([this.api('GET', '/v1/props/inbox'), this.api('GET', '/v1/props/card')]);
    if (!picks.length) return;
    screen.append(h('div', { class: 'section' }, h('span', {}, 'You were picked for')));
    for (const p of picks.slice(0, 5)) {
      screen.append(h('div', { class: 'pick' }, h('div', {}, p.prompt), h('div', { class: 'meta' }, [p.hint || 'someone you met', p.picked_on].join(' · '))));
    }
    if (card.picks) {
      const src = `/v1/props/card.svg?token=${encodeURIComponent(this.token)}&v=${card.picks}`;
      screen.append(h('img', { class: 'card-img', alt: card.headline, src }), h('button', { class: 'go', onclick: () => shareCard(src, card.headline) }, 'Share'));
    }
  }

  async renderYou(screen) {
    const [me] = await Promise.all([this.api('GET', '/v1/me'), this.refreshGame()]);
    const out = h('pre', { class: 'export' });
    const playing = this.game.playing;
    screen.append(
      h('h2', {}, me.user.display_name),
      h('div', { class: 'big-num' }, me.tap_count),
      h('p', { class: 'sub' }, `taps · ${me.connections} ${me.connections === 1 ? 'person' : 'people'}`),
      h('div', { class: 'switch' },
        h('span', {}, 'Outbreak', h('small', {}, playing ? 'Your taps bite, cure and count.' : 'Your taps never bite or cure.')),
        h('button', {
          class: 'toggle', role: 'switch', 'aria-checked': String(playing), 'aria-label': 'Play Outbreak',
          onclick: async () => {
            await this.api('PUT', '/v1/game', { playing: !playing });
            log(`${me.user.display_name} ${playing ? 'sat out of' : 'joined'} Outbreak`);
            await this.refreshGame();
            this.render();
          },
        })),
      h('div', { class: 'actions' },
        h('button', { class: 'link', onclick: async () => { out.textContent = JSON.stringify(await this.api('GET', '/v1/me/export'), null, 2).slice(0, 1500); } }, 'Export data'),
        h('button', {
          class: 'link danger',
          onclick: async () => {
            if (!confirm(`Delete ${me.user.display_name}'s account and everyone they met?`)) return;
            await this.api('DELETE', '/v1/me');
            log(`${me.user.display_name} deleted their account`);
            Object.assign(this, { token: '', user: null, deviceId: null, result: null, game: null, tab: 'tap' });
            hooks.changed(this);
          },
        }, 'Delete account')),
      out,
    );
  }
}


// shareCard rasterises the SVG card to PNG (Instagram and Snapchat take
// images, not SVG) and opens the system share sheet, or downloads it.
export async function shareCard(src, headline) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: 1080, height: 1920 });
  canvas.getContext('2d').drawImage(img, 0, 0);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const file = new File([blob], 'tap-props.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file], text: headline, url: `${location.origin}/props` });
  } else {
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'tap-props.png' });
    link.click();
    log('Saved tap-props.png');
  }
}
