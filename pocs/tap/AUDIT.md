# Tap: end-to-end and product-fit audit (December 2026)

What was checked, what was fixed in this round, and what is still open, in
order of how much it matters before a public launch.

## 1. Fixed in this round

| Finding | Why it mattered | Fix |
|---|---|---|
| **False "Delivered" after removal.** If Ada removed Ben, Ada's phone still acked Ben's messages and then threw them away, so Ben saw "Delivered" for messages nobody would ever read. | A receipt that lies breaks trust in every other receipt. | A phone now only acks chat messages (text, voice, photo) from people it is connected to. Removed or unknown senders get no ack, so the sender stays on "Sent". e2e scenario 7 checks it. |
| **The empty radar was a dead end.** A new user alone in their area saw "Nobody nearby yet" and nothing to do. This is the cold-start problem that kills proximity apps. | Most first opens will be alone. That first screen decides whether they come back. | The radar now says how many people have Tap open within 2 km, as a number only (no names, no positions, rounded down to tens above 10). Alone, it says "You're the first one around here" and offers **Invite people nearby** (share sheet, or copy the link). The empty Chats screen offers an invite too. |
| **No safety guidance anywhere.** | A meet-strangers app with no safety advice is a liability and a bad look (see Omegle below). | A one-time safety note on the radar (meet in public, tell a friend, report and remove), kept on the You screen under "Safety". |

Server: `GET /v1/radar` now returns `around` (count within `AroundM`, default
2000 m, fresh presence only, excluding you). It is a count query; nothing new
is stored. Covered by `TestTheRadarSaysHowManyAreAroundWithoutSayingWho` on
memory and Postgres, and by e2e scenario 17.

### Second review (26 December)

Every claim on the new legal pages was checked against the code.

| Finding | Fix |
|---|---|
| **The 2 km count slowed a busy area down and caused errors.** It ran inside the serializable transaction, so every phone within 2 km conflicted with every other. With 150 phones polling at once through 5 instances, 1,500 radar calls went from 0 errors to 96, and p95 from 31 ms to 613 ms. | Counted outside the transaction, and only when the radar is empty. `TestABusyNeighbourhoodDoesNotFightItself` fails on the old code. |
| **The Terms said we can block phones. We couldn't.** | `TAP_BLOCKED` lists phone IDs removed from Tap. The phone is told, and how to appeal. |
| **A report email couldn't say who it was about.** Nobody could see the other person's phone ID. | The Report sheet has an "email us" link with the ID filled in. |
| **Someone sending an unwanted request couldn't be reported**, only declined. | A request opens, with Report in its menu. |
| **A report made with no signal was lost**, though the app said "Reported". | Reports wait on the phone until the server has them. |
| **People already using Tap never saw the Terms.** | They're shown them once and must agree. Changing `TERMS` in `app.js` asks everyone again. |
| **Pages that weren't accurate**: microphone "while you hold" (it's a tap), rows "deleted" at 30 s (hidden, then erased by the next request), a download that "has everything" (no photos or voice), and "never your exact spot" with no mention of location faking. | Corrected. |
| **Turning the radar off could be undone** for up to 30 s by an update already on its way. | The phone leaves again when that update returns. |

### Third review (26 December, all of it again)

Every file was read again with one question: what breaks, or can be abused, once
strangers use this?

| Finding | Fix |
|---|---|
| **A radar poll asked the database about each person nearby, one at a time.** 150 people meant 150 queries per poll, each a network trip on Vercel. | One query for everyone. 150 nearby: 10.6 ms to 1.7 ms, with the database on the same machine. |
| **A big inbox could be lost.** Everything waiting was sent in one response, after being emptied. Vercel refuses responses over 4.5 MB. | At most 3 MB at a time. |
| **Declining didn't stop anyone.** The same person could ask again at once, for ever, with a buzz each time. | After two declines in a day, their requests don't reach you. They aren't told. At most 20 requests wait at once. |
| **Nobody could be reported without connecting first**, however offensive their name on the radar. | Tapping someone opens their card, with Report and block on it. |
| **A late yes was one-sided** (risk 9 before). | The other phone says it stopped waiting, and the connection is undone. |
| **A full phone could freeze Tap, or lose messages.** A failed save was never noticed; messages were then confirmed as received. | The failure is caught, and nothing is confirmed until it is saved. |
| **The browser may clear a site's storage by itself**, and everything lives there. | Tap asks the browser to keep it. Browsers may still say no. |
| **Losing the location signal for a moment turned the radar off.** | It stays on where you last were. |
| **Friends could connect and remove each other all day for XP.** | A person counts once a week. |
| **Dares pushed people to message strangers** ("Say hi to 3 people"), and most were impossible alone. | Replaced with Arena dares. |
| **Any redraw scrolled you to the top**, and cut off Japanese, Chinese or Korean words being typed. | Both fixed. |
| **A message that never arrived lost its label after a day.** | It says "Not delivered". |
| **Names could hide invisible or right-to-left characters**, to look blank or like someone else. | Removed. |
| **Some browsers' voice clips could be refused** because they write the format differently. | Formats are matched properly. Not yet tried on those phones. |
| **After a day off the radar, only a reload brought it back**; private browsing got stuck on "Starting…". | A "Try again" button; a clear message. |
| **The weekly game stopped once you'd connected with everyone you know.** | Duels. See the Arena in the README. |

## 2. Open risks, most serious first

1. **Age assurance is a checkbox.** Omegle's shutdown came after a lawsuit
   centred on exactly this: a self-declared age gate plus thin moderation, used
   by adults to reach minors. Regulation has moved since (UK Online Safety Act,
   US state app-store age laws, the EU guidelines). A checkbox will not meet them for a
   meet-strangers product. Options, cheapest first: app-store age signals once
   shipped as a native app; a third-party age estimate at onboarding (selfie
   estimate, no ID stored); restricting launch to verified communities
   (a campus e-mail domain).
2. **Location spoofing (partly fixed).** Jumps no one could travel, and turning up
   too often, are now limited per phone and per network. Small steps still look
   like walking, so a patient person can still narrow someone down to a cell.
   **Background:** the server trusts the geohash the
   phone sends. Someone can claim many positions and narrow down where a target
   is. Tap's rounding to a ~38 m cell and its ~100 m radar limit this
   to "which cell", which is better than the 2 m attacks shown on big dating
   apps in 2024, but it is still a cell. Still possible: random
   jitter in who counts as nearby.
3. **Fake identities and floods (mostly fixed).** One network can't fill a crowded
   radar or hide someone by itself any more: see Limits in the README. Someone
   with many addresses still can. **Background:** keys are free, so one person can fill the
   nearest 30 slots or mass-report someone. Still possible: reports
   weighted by key age; a small proof-of-work on key creation.
4. **No push.** Requests and messages wait on the server for 10 minutes and
   need both phones to have Tap open. This is the honest cost of "nothing is
   saved". Web Push would need a stored push endpoint per device: a deliberate
   trade-off for you to make, not a default.
5. ~~Byte budget.~~ Fixed: limits on large envelopes per phone and per network.
6. **The game trusts phones.** Scores and roles are computed on each phone. Fine
   for fun; do not attach prizes to it.
7. **Not tested on real phones.** All tests run in desktop Chromium with fake
   location, microphone and camera. Safari on iOS (voice recording formats,
   background tabs, the share sheet) needs a hands-on pass before launch.
8. **Legal pages.** Done: Safety, Community rules, Terms and Privacy pages
   are live in the app, and `TRUST_AND_SAFETY.md` says how to handle reports.
   They still need a lawyer's review.
9. ~~A late yes can be one-sided.~~ Fixed.
10. **Duels trust how a round was played.** Scores are checked by replaying the
    taps, but a bot, or practising a round before sending it, isn't caught.
11. **The new look has only been seen in desktop Chromium.** The radar and Arena
    draw all the time they're open, so check heat and battery on an older phone.

## 3. Product fit

**What is strong.** Tap sits on two real currents: young people moving towards
in-person meeting (dating apps adding IRL events, friend-making apps growing)
and growing distrust of apps that keep everything. "Nothing is saved on our
end" is true here and is a real reason to pick it. Connect-first (request,
accept) fixes the main thing that made Omegle-style random chat unpleasant.
The outbreak game gives people a reason to open the app when nobody is new.

**What decides whether it works: density.** A proximity app is worth
nothing unless several people near you have it open at the same moment. Every
earlier attempt (Highlight, Sonar, 50 Feet Away, campus proximity apps) hit
this. What works, per the research below: launch in one dense place at a
time (one campus, one festival, one venue), seed it with people who will
open it at the same time, and give them a reason to open it *now*.

**Recommended next steps, in order:**

1. **Event or venue mode with a QR code.** A host prints a QR code; scanning it
   opens Tap with a time-boxed room (a party, a class, a meetup). It fixes
   density by design and is the safest launch path.
2. ~~Rate limits and a speed check on location~~ (risks 2, 3 and 5). Done.
3. **Age assurance decision** (risk 1) before any public marketing.
4. ~~Terms, privacy policy, community rules, a report contact.~~ Done; still needs a lawyer's review.
5. **Real-device test pass** on iPhone Safari and Android Chrome.
6. Then consider **Web Push**, knowing what it stores.

## 4. Research sources

- Cold start and density: andrewchen.com/how-to-solve-the-cold-start-problem-for-social-products/ ;
  producthunt.com/posts/50-feet-away ; swunicorn.substack.com/p/designing-matchbox ;
  dev.to (Chillmatch build notes) ; BYU-Idaho write-up on a campus proximity app.
- Omegle's shutdown: npr.org/2023/11/09/1211807851/omegle-shut-down-leif-k-brooks ;
  slashgear.com/1445369/why-omegle-shut-down-explained/ ; Gizmodo coverage.
- Location leaks in dating apps: research.checkpoint.com/2024/the-illusion-of-privacy-geolocation-risks-in-modern-dating-apps/ ;
  techcrunch.com/2024/07/31/bumble-and-hinge-allowed-stalkers-to-pinpoint-users-locations-down-to-2-meters-researchers-say ;
  arxiv.org/pdf/1604.07850 ; ESET, "The great location leak".
- Age verification law: jumio.com/age-verification-laws/ ; xident.io (dating app age verification, 2026).
- The move to in-person meeting: fortune.com/2026/09/20/dating-apps-tinder-bumble-breeze-irl-events-gen-z-swipe-fatigue/ ;
  techcrunch.com/2026/12/13/as-people-look-for-ways-to-make-new-friends-here-are-the-apps-promising-to-help/
