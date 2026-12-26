package store

import (
	"slices"
	"strings"
	"sync"
	"time"
)

// Memory is a Store for one process: local runs and tests.
type Memory struct {
	mu       sync.Mutex
	presence map[string]Presence
	mail     []Mail
	nextMail int64
	reports  map[[2]string]time.Time // (reporter, about)
}

func NewMemory() *Memory {
	return &Memory{presence: map[string]Presence{}, reports: map[[2]string]time.Time{}}
}

func (m *Memory) Tx(fn func(Tx) error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return fn((*memTx)(m))
}

type memTx Memory

func (t *memTx) PutPresence(p Presence) { t.presence[p.Device] = p }

func (t *memTx) DeletePresence(device string) { delete(t.presence, device) }

func (t *memTx) PresenceNear(minLat, maxLat, minLon, maxLon float64, since time.Time) []Presence {
	var out []Presence
	for _, p := range t.presence {
		if !p.UpdatedAt.Before(since) && p.Lat >= minLat && p.Lat <= maxLat && p.Lon >= minLon && p.Lon <= maxLon {
			out = append(out, p)
		}
	}
	slices.SortFunc(out, func(a, b Presence) int { return strings.Compare(a.Device, b.Device) })
	return out
}

func (m *Memory) CountNear(minLat, maxLat, minLon, maxLon float64, since time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len((*memTx)(m).PresenceNear(minLat, maxLat, minLon, maxLon, since)), nil
}

func (t *memTx) PutMail(m Mail) {
	t.nextMail++
	m.ID = t.nextMail
	t.mail = append(t.mail, m)
}

func (t *memTx) TakeMail(to string) []Mail {
	var out []Mail
	for i, m := range t.mail {
		if m.To == to && m.Payload != "" {
			out = append(out, m)
			t.mail[i].Payload = ""
		}
	}
	return out
}

func (t *memTx) SentSince(from string, since time.Time) int {
	n := 0
	for _, m := range t.mail {
		if m.From == from && !m.CreatedAt.Before(since) {
			n++
		}
	}
	return n
}

func (t *memTx) PutReport(reporter, about string, at time.Time) {
	t.reports[[2]string{reporter, about}] = at
}

func (t *memTx) Reporters(about string, since time.Time) int {
	n := 0
	for k, at := range t.reports {
		if k[1] == about && !at.Before(since) {
			n++
		}
	}
	return n
}

func (t *memTx) Forget(presenceBefore, mailBefore, reportsBefore time.Time) {
	for k, p := range t.presence {
		if p.UpdatedAt.Before(presenceBefore) {
			delete(t.presence, k)
		}
	}
	t.mail = slices.DeleteFunc(t.mail, func(m Mail) bool { return m.CreatedAt.Before(mailBefore) })
	for k, at := range t.reports {
		if at.Before(reportsBefore) {
			delete(t.reports, k)
		}
	}
}
