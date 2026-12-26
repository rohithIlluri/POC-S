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
	reports  map[[2]string]report // (reporter, about)
	rates    map[string]rate
}

type report struct {
	net string
	at  time.Time
}

type rate struct {
	n    int
	ends time.Time
}

func NewMemory() *Memory {
	return &Memory{presence: map[string]Presence{}, reports: map[[2]string]report{}, rates: map[string]rate{}}
}

func (m *Memory) Tx(fn func(Tx) error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return fn((*memTx)(m))
}

type memTx Memory

func (t *memTx) PutPresence(p Presence) { t.presence[p.Device] = p }

func (t *memTx) DeletePresence(device string) { delete(t.presence, device) }

func (t *memTx) PresenceOf(device string) (Presence, bool) { p, ok := t.presence[device]; return p, ok }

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

func (m *Memory) CountNet(net, notDevice string, since time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, p := range m.presence {
		if p.Net == net && p.Device != notDevice && !p.UpdatedAt.Before(since) {
			n++
		}
	}
	return n, nil
}

func (m *Memory) Take(key string, n int, window time.Duration, now time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rates[key]
	if !r.ends.After(now) {
		r = rate{ends: now.Add(window)}
	}
	r.n += n
	m.rates[key] = r
	return r.n, nil
}

func (t *memTx) PutMail(m Mail) {
	t.nextMail++
	m.ID = t.nextMail
	t.mail = append(t.mail, m)
}

func (t *memTx) TakeMail(to string, maxBytes int) []Mail {
	var out []Mail
	size := 0
	for i, m := range t.mail {
		if m.To == to && m.Payload != "" {
			if size += len(m.Payload); size > maxBytes {
				break
			}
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

func (t *memTx) PutReport(reporter, about, net string, at time.Time) {
	t.reports[[2]string{reporter, about}] = report{net: net, at: at}
}

func (t *memTx) Reporters(about []string, since time.Time, perNet int) map[string]int {
	out := map[string]int{}
	nets := map[[2]string]int{}
	for k, r := range t.reports {
		if r.at.Before(since) || !slices.Contains(about, k[1]) {
			continue
		}
		if r.net != "" && perNet > 0 {
			n := [2]string{k[1], r.net}
			if nets[n]++; nets[n] > perNet {
				continue
			}
		}
		out[k[1]]++
	}
	return out
}

func (t *memTx) Forget(presenceBefore, mailBefore, reportsBefore, now time.Time) {
	for k, p := range t.presence {
		if p.UpdatedAt.Before(presenceBefore) {
			delete(t.presence, k)
		}
	}
	t.mail = slices.DeleteFunc(t.mail, func(m Mail) bool { return m.CreatedAt.Before(mailBefore) })
	for k, r := range t.reports {
		if r.at.Before(reportsBefore) {
			delete(t.reports, k)
		}
	}
	for k, r := range t.rates {
		if !r.ends.After(now) {
			delete(t.rates, k)
		}
	}
}
