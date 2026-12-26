package relay

import (
	"crypto/hmac"
	"crypto/sha256"
	"net"
	"net/http"
	"net/netip"
	"sort"
	"strings"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/geo"
)

// Keys are free, so a limit per phone alone stops nobody. These also limit each
// network (an IPv4 address or an IPv6 /64). A party or a campus shares one
// address, so the network limits are generous, and mostly keep one network from
// dominating rather than shutting it out.
type Limits struct {
	Window        time.Duration // for arrivals
	PhoneArrivals int           // times one phone may appear on the radar, or jump, in a window
	NetArrivals   int           // the same for a network
	NetPhones     int           // phones one network may have on the radar at once
	NetShare      int           // places one network gets on a crowded radar before others are served
	NetReports    int           // reporters from one network that count against one phone
	PhoneReportsH int           // reports one phone may make an hour
	NetReportsH   int
	NetMailMin    int // envelopes a minute from one network
	PhoneBytesMin int // bytes a minute in large envelopes (voice, photos)
	NetBytesMin   int
}

func DefaultLimits() Limits {
	return Limits{
		Window: 10 * time.Minute, PhoneArrivals: 30, NetArrivals: 1000, NetPhones: 250, NetShare: 10,
		NetReports: 2, PhoneReportsH: 20, NetReportsH: 200,
		NetMailMin: 3000, PhoneBytesMin: 3 << 20, NetBytesMin: 60 << 20,
	}
}

const (
	bigEnvelope = 4 << 10 // smaller envelopes (text) don't count towards the byte limits
	jumpSlackM  = 2000    // a first fix can be this far off
	maxSpeedMS  = 100     // metres a second: faster than a fast train
)

// network is a keyed fingerprint of the caller's IP address, or "" when the
// address isn't known. Unknown callers skip the network limits: guessing would
// put everybody behind one proxy in a single "network" and lock them all out.
func (s *Server) network(r *http.Request) string {
	raw := ""
	if s.cfg.TrustProxy {
		// Vercel overwrites these, so a client can't choose its own address.
		raw = r.Header.Get("X-Vercel-Forwarded-For")
		if raw == "" {
			raw = r.Header.Get("X-Forwarded-For")
		}
		raw = strings.TrimSpace(raw[strings.LastIndex(raw, ",")+1:]) // the one our own proxy added
	} else if r.Header.Get("X-Forwarded-For") == "" { // otherwise it's a proxy we weren't told about
		raw, _, _ = net.SplitHostPort(r.RemoteAddr)
	}
	addr, err := netip.ParseAddr(raw)
	if err != nil {
		return ""
	}
	addr = addr.Unmap().WithZone("")
	if addr.Is6() { // one home or phone gets a whole /64
		p, _ := addr.Prefix(64)
		addr = p.Addr()
	}
	return s.fingerprint("net", addr.String())
}

func (s *Server) fingerprint(kind, v string) string {
	m := hmac.New(sha256.New, s.cfg.Secret)
	m.Write([]byte(kind + "|" + v))
	return b64.EncodeToString(m.Sum(nil)[:16])
}

// take uses n of a limit and reports whether there was room. If the store is
// down the caller's own request fails anyway, so here it lets it through.
func (s *Server) take(kind, who string, n, max int, window time.Duration) bool {
	if who == "" || max <= 0 {
		return true
	}
	used, err := s.st.Take(s.fingerprint(kind, who), n, window, s.cfg.Now())
	if err != nil {
		s.cfg.Logf("limit %s: %v", kind, err)
		return true
	}
	return used <= max
}

var tooFast = fail(429, "rate_limited", "slow down a little")

// arrive is asked when a phone appears on the radar, or turns up somewhere it
// couldn't have travelled to. Ordinary updates cost nothing.
func (s *Server) arrive(c caller) error {
	l := s.cfg.Limits
	if !s.take("arrive", c.device, 1, l.PhoneArrivals, l.Window) || !s.take("arrive-net", c.net, 1, l.NetArrivals, l.Window) {
		return tooFast
	}
	if c.net == "" || l.NetPhones <= 0 {
		return nil
	}
	n, err := s.st.CountNet(c.net, c.device, s.cfg.Now().Add(-s.cfg.Fresh))
	if err != nil {
		s.cfg.Logf("limit phones: %v", err)
		return nil
	}
	if n >= l.NetPhones {
		return fail(429, "network_full", "too many phones on this network have the radar open")
	}
	return nil
}

func (s *Server) maySend(c caller, size int) bool {
	l := s.cfg.Limits
	if !s.take("mail-net", c.net, 1, l.NetMailMin, time.Minute) {
		return false
	}
	return size <= bigEnvelope ||
		s.take("bytes", c.device, size, l.PhoneBytesMin, time.Minute) && s.take("bytes-net", c.net, size, l.NetBytesMin, time.Minute)
}

func (s *Server) mayReport(c caller) bool {
	l := s.cfg.Limits
	return s.take("report", c.device, 1, l.PhoneReportsH, time.Hour) && s.take("report-net", c.net, 1, l.NetReportsH, time.Hour)
}

// jumped says whether a phone moved further than anyone could travel.
func jumped(was store.Presence, geohash string, now time.Time) bool {
	return geo.GeohashDistanceM(was.Geohash, geohash) > jumpSlackM+maxSpeedMS*now.Sub(was.UpdatedAt).Seconds()
}

// share picks who a crowded radar lists. people is closest first. Each network
// gets up to perNet places, then the closest of the rest fill what's left: a
// flood of fake phones from one address can't push everyone else off, and a
// party on one Wi-Fi still fills the radar.
func share(people []person, max, perNet int) []person {
	if max <= 0 || len(people) <= max {
		return people
	}
	if perNet <= 0 {
		return people[:max]
	}
	used := map[string]int{}
	var out, rest []person
	for _, p := range people {
		if p.net != "" && used[p.net] >= perNet {
			rest = append(rest, p)
			continue
		}
		used[p.net]++
		out = append(out, p)
	}
	if len(out) >= max {
		return out[:max]
	}
	out = append(out, rest[:max-len(out)]...)
	sort.SliceStable(out, func(i, j int) bool { return out[i].dist < out[j].dist })
	return out
}
