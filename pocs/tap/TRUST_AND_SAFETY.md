# Tap: trust and safety playbook

The public pages are in the app: [Safety](web/safety.html),
[Community rules](web/rules.html), [Terms](web/terms.html) and
[Privacy](web/privacy.html), served at `/safety.html`, `/rules.html`,
`/terms.html` and `/privacy.html`. They're linked from sign-up, the
radar's safety note, the Report sheet and the You screen.

This file is for whoever runs Tap: what to do when something comes in.

> These documents were drafted without a lawyer. Before a public launch,
> have a US lawyer review the Terms and Privacy policy, especially the
> liability cap, governing-law clause (it names "the state in which the
> operator lives": put the actual state in), and whether to add an
> arbitration clause.

## What we can and cannot see

| We have | For how long |
|---|---|
| Radar presence: phone ID, public keys, first name, ~38 m map cell, network fingerprint | 30 seconds |
| Sealed mail: sender and receiver phone IDs, time; content unreadable | content wiped on delivery, row gone in 10 min |
| Reports: reporter and reported phone IDs, reporter's network fingerprint, time | 24 hours |
| Limits: counters per phone and network, under fingerprints | an hour at most |
| `TAP_BLOCKED`: IDs of phones you removed | until you take them out |
| Vercel request logs: IP, user agent, path, time | Vercel's retention for the plan |

The network fingerprint is made from an IP address and a secret key. Anyone who
has `DATABASE_URL` could test whether a given address matches one, so treat that
setting as sensitive.

We **cannot** read messages, voice clips or photos, cannot tie a phone ID
to a real person, and cannot restore anyone's data. Say this plainly to
anyone who asks for more.

## The contact inbox

Every page lists `rohith.illuri@gmail.com`. Check it at least daily while
Tap is live. Use a Gmail label or filter on "Tap".

### A safety report from a user

1. Reply within 24 hours. Thank them, and if they mention danger, point them
   to 911 and the hotlines on the Safety page.
2. Ask for: what happened, when, roughly where, the other person's name as
   shown, their phone ID (if they used the link, it's already there), and screenshots.
3. Block the phone if the report is credible. You need its full 22-character
   phone ID: the "email us" link on the Report sheet fills it in.
   - In Vercel, open the project's Settings → Environment Variables and add the
     ID to `TAP_BLOCKED` (several IDs are separated by commas).
   - Redeploy. The phone can no longer be seen, send or report, and Tap tells
     its owner it was removed and how to email you.
   - To undo it, take the ID out and redeploy.
   - Its owner can still start again by clearing their browser data, which makes
     a new ID. Blocking slows someone down; it doesn't keep them out.
4. Keep a short private log: date, summary, action taken. Delete it after a
   year unless there's a legal reason to keep it.

### Anything involving a child

- **Someone under 18 on Tap**: block the phone and reply to the reporter.
- **Child sexual abuse material (CSAM)**: US law (18 U.S.C. § 2258A) requires
  a provider with actual knowledge to report it to NCMEC's CyberTipline:
  https://report.cybertip.org. Do it promptly. **Do not** download,
  forward or keep copies beyond what the CyberTipline asks for. Preserve the
  report itself for 1 year (§ 2258A(h)).
- If a child is in immediate danger, call 911.

### Law enforcement requests

1. Ask for the legal process in writing (subpoena, court order or warrant)
   sent to the contact address. Check it's genuine: call the agency back
   on a number you find yourself.
2. Answer truthfully about what exists (table above). Usually that is
   nothing, because rows are gone within minutes.
3. Emergency requests (imminent risk of death or serious injury) may be
   answered without process under 18 U.S.C. § 2702(c)(4). Use judgement.
4. Get legal advice for anything unusual.

### Privacy requests (access, delete, correct)

Reply within 30 days. Explain that everything is on their phone: You →
Download my data, or You → Delete everything. We hold nothing linked to them, unless their
phone ID is in `TAP_BLOCKED`.

### Copyright complaints

Content isn't public, so these should be rare. If one comes in, reply, and
block the phone if it's credible. Register a DMCA agent with the US Copyright
Office only if Tap starts hosting anything public.

## Roadmap (safety items)

These are from `AUDIT.md`, in order:

1. **Age assurance** beyond the checkbox before public marketing.
2. **Real-device testing** of the Report sheet and links on iPhone and Android.
3. Move to a dedicated contact address (e.g. `safety@` on Tap's own domain)
   and update `CONTACT` in `web/app.js` and the four pages.
