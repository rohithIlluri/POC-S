package store_test

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store/storetest"
	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
)

// These tests are the contract every Store implementation must meet. They
// run against memory by default and against Postgres with TAP_TEST_PG set.

var t0 = time.Date(2026, 10, 19, 18, 0, 0, 0, time.UTC)

func tx(t *testing.T, st store.Store, fn func(store.Tx)) {
	t.Helper()
	if err := st.Tx(func(tx store.Tx) error { fn(tx); return nil }); err != nil {
		t.Fatalf("%s: %v", storetest.Kind(), err)
	}
}

func seedUsers(t *testing.T, st store.Store, ids ...string) {
	tx(t, st, func(x store.Tx) {
		for _, id := range ids {
			x.PutUser(store.User{ID: id, DisplayName: id, CreatedAt: t0})
		}
	})
}

func TestUsersSessionsDevices(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a")
	tx(t, st, func(x store.Tx) {
		if u, ok := x.User("usr_a"); !ok || u.DisplayName != "usr_a" || !u.CreatedAt.Equal(t0) {
			t.Errorf("User = %+v %v", u, ok)
		}
		if _, ok := x.User("usr_missing"); ok {
			t.Error("missing user found")
		}
		u, _ := x.User("usr_a")
		u.Frozen = true
		x.PutUser(u)
		x.PutSession("tok", "usr_a", t0.Add(time.Hour))
		x.PutDevice(store.Device{ID: "dev_2", UserID: "usr_a", PublicKey: "k2", AttestStatus: "dev", CreatedAt: t0.Add(time.Second)})
		x.PutDevice(store.Device{ID: "dev_1", UserID: "usr_a", PublicKey: "k1", AttestStatus: "dev", CreatedAt: t0})
	})
	tx(t, st, func(x store.Tx) {
		if u, _ := x.User("usr_a"); !u.Frozen {
			t.Error("PutUser update lost")
		}
		if id, ok := x.SessionUser("tok", t0); !ok || id != "usr_a" {
			t.Errorf("SessionUser = %q %v", id, ok)
		}
		if _, ok := x.SessionUser("tok", t0.Add(2*time.Hour)); ok {
			t.Error("expired session accepted")
		}
		ds := x.DevicesOf("usr_a")
		if len(ds) != 2 || ds[0].ID != "dev_1" {
			t.Errorf("DevicesOf order = %+v", ds)
		}
	})
}

func TestPendingClaims(t *testing.T) {
	st := storetest.New(t)
	claim := func(dev string, dist int) store.PendingClaim {
		return store.PendingClaim{PairKey: "a.b", UserID: "u_" + dev, IssuedAt: t0, ReceivedAt: t0,
			Claim: protocol.Claim{DeviceID: dev, Nonce: "a", PeerNonce: "b", DistanceCM: dist, Geohash: "9yzgez3", Transport: protocol.TransportUWB}}
	}
	tx(t, st, func(x store.Tx) {
		x.PutPendingClaim(claim("d1", 4))
		x.PutPendingClaim(claim("d1", 5)) // a retry replaces, not appends
		x.PutPendingClaim(claim("d2", 6))
	})
	tx(t, st, func(x store.Tx) {
		pcs := x.PendingClaims("a.b")
		if len(pcs) != 2 || pcs[0].Claim.DistanceCM != 5 || pcs[0].Claim.Transport != protocol.TransportUWB {
			t.Fatalf("PendingClaims = %+v", pcs)
		}
		x.DeletePendingClaim("a.b", "d1")
	})
	tx(t, st, func(x store.Tx) {
		if pcs := x.PendingClaims("a.b"); len(pcs) != 1 || pcs[0].Claim.DeviceID != "d2" {
			t.Errorf("after delete = %+v", pcs)
		}
	})
}

func TestTapsEdgesAndEvents(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a", "usr_b", "usr_c")
	mk := func(id, a, b string, at time.Time, gh string) store.Tap {
		return store.Tap{ID: id, UserA: a, UserB: b, DeviceA: "d_" + a, DeviceB: "d_" + b, CreatedAt: at,
			Geohash: gh, PairKey: "pk_" + id, Signature: "sig",
			Receipt: protocol.Receipt{TapID: id, UserA: a, UserB: b, CreatedAt: at.UnixMilli(), Geohash: gh, PairKey: "pk_" + id}}
	}
	tx(t, st, func(x store.Tx) {
		x.PutTap(mk("tap_1", "usr_a", "usr_b", t0, "9yzgez3"))
		x.PutTap(mk("tap_2", "usr_a", "usr_c", t0.Add(time.Minute), "9yzgez4"))
		x.PutTap(mk("tap_3", "usr_b", "usr_c", t0.Add(2*time.Hour), "dr5regw")) // elsewhere, later
		x.PutEdge(store.Edge{UserA: "usr_a", UserB: "usr_b", CreatedAt: t0, FirstTapID: "tap_1", LastTapAt: t0, TapCount: 1, Status: store.EdgeActive})
		x.PutMeta(store.EdgeMeta{OwnerID: "usr_a", OtherID: "usr_b", Note: "DevFest", HidePlace: true})
		x.PutBlock("usr_c", "usr_a")
		x.PutReport(store.Report{ID: "r1", ReporterID: "usr_a", SubjectID: "usr_c", Reason: "spam", CreatedAt: t0})
		x.PutReport(store.Report{ID: "r2", ReporterID: "usr_a", SubjectID: "usr_c", Reason: "spam", CreatedAt: t0})
		x.PutReport(store.Report{ID: "r3", ReporterID: "usr_b", SubjectID: "usr_c", Reason: "spam", CreatedAt: t0})
		x.PutEvent(store.Event{ID: "evt_1", Geohash6: "9yzgez", Start: t0, End: t0.Add(time.Minute), TapCount: 2, Members: []string{"usr_a", "usr_b", "usr_c", "deleted"}})
	})
	tx(t, st, func(x store.Tx) {
		tp, ok := x.TapByPairKey("pk_tap_1")
		if !ok || tp.Receipt.TapID != "tap_1" || tp.DeviceB != "d_usr_b" {
			t.Errorf("TapByPairKey = %+v %v", tp, ok)
		}
		tp.EventID = "evt_1"
		x.PutTap(tp)
		near := x.TapsNearSince("9yzgez", t0)
		if len(near) != 2 || near[0].ID != "tap_1" || near[1].ID != "tap_2" {
			t.Errorf("TapsNearSince = %v", ids(near))
		}
		if n := x.TapsByDeviceSince("d_usr_a", t0.Add(30*time.Second)); n != 1 {
			t.Errorf("TapsByDeviceSince = %d", n)
		}
		e, ok := x.Edge("usr_b", "usr_a") // either order
		if !ok || e.TapCount != 1 {
			t.Errorf("Edge = %+v %v", e, ok)
		}
		e.TapCount, e.Status = 2, store.EdgeRemovedByA
		x.PutEdge(e)
		if m := x.Meta("usr_b", "usr_a"); m.Note != "" || m.OwnerID != "usr_b" {
			t.Errorf("default meta = %+v", m)
		}
		if !x.Blocked("usr_a", "usr_c") || !x.Blocked("usr_c", "usr_a") || x.Blocked("usr_a", "usr_b") {
			t.Error("Blocked is not symmetric")
		}
		if n := x.DistinctReporters("usr_c"); n != 2 {
			t.Errorf("DistinctReporters = %d", n)
		}
		ev, ok := x.ActiveEventNear("9yzgez", t0)
		if !ok || ev.ID != "evt_1" || len(ev.Members) != 3 {
			t.Errorf("ActiveEventNear = %+v %v", ev, ok)
		}
		if _, ok := x.ActiveEventNear("9yzgez", t0.Add(time.Hour)); ok {
			t.Error("stale event still active")
		}
		ev.Members = []string{"usr_a", "usr_b"}
		ev.Name = "DevFest"
		x.PutEvent(ev)
	})
	tx(t, st, func(x store.Tx) {
		if tp, _ := x.Tap("tap_1"); tp.EventID != "evt_1" {
			t.Errorf("PutTap update lost: %+v", tp)
		}
		if e, _ := x.Edge("usr_a", "usr_b"); e.TapCount != 2 || e.Status != store.EdgeRemovedByA {
			t.Errorf("PutEdge update lost: %+v", e)
		}
		if evs := x.EventsOf("usr_c"); len(evs) != 0 {
			t.Errorf("removed member still sees event: %+v", evs)
		}
		if evs := x.EventsOf("usr_a"); len(evs) != 1 || evs[0].Name != "DevFest" {
			t.Errorf("EventsOf = %+v", evs)
		}
		x.DeleteUser("usr_a")
	})
	tx(t, st, func(x store.Tx) {
		if _, ok := x.User("usr_a"); ok {
			t.Error("deleted user still found")
		}
		if len(x.EdgesOf("usr_b")) != 0 {
			t.Error("deleted user's edges remain")
		}
		if tp, _ := x.Tap("tap_1"); tp.UserA != "deleted" || tp.DeviceA != "" || tp.Receipt.UserA != "" || tp.Signature != "" {
			t.Errorf("tap not anonymised: %+v", tp)
		}
		if x.Blocked("usr_c", "usr_a") || x.DistinctReporters("usr_c") != 1 {
			t.Error("deleted user's blocks/reports remain")
		}
		if ev, _ := x.Event("evt_1"); len(ev.Members) != 1 || ev.Members[0] != "usr_b" {
			t.Errorf("event members after delete = %v", ev.Members)
		}
	})
}

func ids(ts []store.Tap) []string {
	var out []string
	for _, t := range ts {
		out = append(out, t.ID)
	}
	return out
}

// TestCheckThenInsertIsAtomic is the property the matching engine relies
// on: many concurrent transactions doing "if no tap for this pair, insert
// one" produce exactly one tap.
func TestCheckThenInsertIsAtomic(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a", "usr_b")
	var wg sync.WaitGroup
	var mu sync.Mutex
	won := 0
	for i := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			inserted := false
			err := st.Tx(func(x store.Tx) error {
				inserted = false
				if _, ok := x.TapByPairKey("pk_race"); ok {
					return nil
				}
				x.PutTap(store.Tap{ID: "tap_race_" + string(rune('a'+i)), UserA: "usr_a", UserB: "usr_b", CreatedAt: t0, Geohash: "9yzgez3", PairKey: "pk_race"})
				inserted = true
				return nil
			})
			if err != nil {
				t.Errorf("tx: %v", err)
				return
			}
			if inserted {
				mu.Lock()
				won++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if won != 1 {
		t.Fatalf("%s: %d transactions inserted a tap for the same pair, want 1", storetest.Kind(), won)
	}
}

func TestTxReturnsFnError(t *testing.T) {
	st := storetest.New(t)
	sentinel := errors.New("stop")
	if err := st.Tx(func(store.Tx) error { return sentinel }); !errors.Is(err, sentinel) {
		t.Fatalf("Tx = %v, want the fn's error", err)
	}
}

func TestPropsRoundsAndVotes(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a", "usr_b", "usr_c")
	tx(t, st, func(x store.Tx) {
		x.PutPropsRound(store.PropsRound{UserID: "usr_a", Week: "2026-W43", CreatedAt: t0, Polls: []store.PropsPoll{
			{PromptID: "p_coffee", Options: []string{"usr_b", "usr_c"}},
			{PromptID: "p_story", Options: []string{"usr_c", "usr_b"}},
		}})
		x.PutPropsVote(store.PropsVote{ID: "v1", VoterID: "usr_a", PickedID: "usr_b", PromptID: "p_coffee", Week: "2026-W43", CreatedAt: t0})
		x.PutPropsVote(store.PropsVote{ID: "v2", VoterID: "usr_c", PickedID: "usr_b", PromptID: "p_story", Week: "2026-W43", EventID: "evt_1", CreatedAt: t0.Add(time.Minute)})
		x.PutPropsVote(store.PropsVote{ID: "v3", VoterID: "usr_b", PickedID: "usr_c", PromptID: "p_story", Week: "2026-W43", CreatedAt: t0})
	})
	tx(t, st, func(x store.Tx) {
		r, ok := x.PropsRound("usr_a", "2026-W43")
		if !ok || len(r.Polls) != 2 || r.Polls[1].Options[0] != "usr_c" || r.Polls[0].Answered {
			t.Fatalf("PropsRound = %+v %v", r, ok)
		}
		r.Polls[0].Answered = true
		x.PutPropsRound(r)
		if _, ok := x.PropsRound("usr_a", "2026-W44"); ok {
			t.Error("round found for the wrong week")
		}
		vs := x.PropsVotesFor("usr_b", t0)
		if len(vs) != 2 || vs[0].ID != "v2" || vs[0].EventID != "evt_1" {
			t.Errorf("PropsVotesFor = %+v", vs)
		}
		if vs := x.PropsVotesFor("usr_b", t0.Add(30*time.Second)); len(vs) != 1 {
			t.Errorf("since filter: %+v", vs)
		}
	})
	tx(t, st, func(x store.Tx) {
		if r, _ := x.PropsRound("usr_a", "2026-W43"); !r.Polls[0].Answered {
			t.Error("answered flag lost")
		}
		x.DeleteUser("usr_c")
	})
	tx(t, st, func(x store.Tx) {
		// usr_c's vote for usr_b and usr_b's vote for usr_c both go with the account.
		if vs := x.PropsVotesFor("usr_b", t0); len(vs) != 1 || vs[0].VoterID != "usr_a" {
			t.Errorf("after delete: %+v", vs)
		}
		x.DeleteUser("usr_a")
		if _, ok := x.PropsRound("usr_a", "2026-W43"); ok {
			t.Error("deleted user's round remains")
		}
	})
}

// TestEdgeOrderIsByteOrder pins that edges accept ids ordered the way
// store.Pair orders them (bytes), whatever the database's collation: under
// en_US, "usr_U…" sorts after "usr_t…".
func TestEdgeOrderIsByteOrder(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_Uppercase", "usr_tlower")
	a, b := store.Pair("usr_tlower", "usr_Uppercase")
	if a != "usr_Uppercase" {
		t.Fatalf("Pair is not byte order: %s, %s", a, b)
	}
	tx(t, st, func(x store.Tx) {
		x.PutEdge(store.Edge{UserA: a, UserB: b, CreatedAt: t0, FirstTapID: "tap_1", LastTapAt: t0, TapCount: 1, Status: store.EdgeActive})
	})
	tx(t, st, func(x store.Tx) {
		if _, ok := x.Edge("usr_tlower", "usr_Uppercase"); !ok {
			t.Error("edge not found")
		}
	})
}

func TestPruneHandshakes(t *testing.T) {
	st := storetest.New(t)
	tx(t, st, func(x store.Tx) {
		x.PutNonce(store.Nonce{Value: "old", DeviceID: "d", IssuedAt: t0})
		x.PutNonce(store.Nonce{Value: "new", DeviceID: "d", IssuedAt: t0.Add(2 * time.Minute)})
		x.PutPendingClaim(store.PendingClaim{PairKey: "o.p", UserID: "u", IssuedAt: t0, ReceivedAt: t0,
			Claim: protocol.Claim{DeviceID: "d1", Geohash: "9yzgez3", Transport: protocol.TransportUWB}})
		x.PutPendingClaim(store.PendingClaim{PairKey: "n.p", UserID: "u", IssuedAt: t0, ReceivedAt: t0.Add(2 * time.Minute),
			Claim: protocol.Claim{DeviceID: "d1", Geohash: "9yzgez3", Transport: protocol.TransportUWB}})
		x.PruneHandshakes(t0.Add(time.Minute))
	})
	tx(t, st, func(x store.Tx) {
		if _, ok := x.Nonce("old"); ok {
			t.Error("old nonce not pruned")
		}
		if _, ok := x.Nonce("new"); !ok {
			t.Error("fresh nonce pruned")
		}
		if len(x.PendingClaims("o.p")) != 0 || len(x.PendingClaims("n.p")) != 1 {
			t.Error("pending claims pruned wrongly")
		}
	})
}

func TestActiveEventNearPicksMostRecent(t *testing.T) {
	st := storetest.New(t)
	tx(t, st, func(x store.Tx) {
		x.PutEvent(store.Event{ID: "evt_old", Geohash6: "9yzgez", Start: t0, End: t0.Add(10 * time.Minute)})
		x.PutEvent(store.Event{ID: "evt_new", Geohash6: "9yzgez", Start: t0, End: t0.Add(20 * time.Minute)})
		x.PutEvent(store.Event{ID: "evt_mid", Geohash6: "9yzgez", Start: t0, End: t0.Add(15 * time.Minute)})
	})
	for range 5 { // map iteration order varies; the answer must not
		tx(t, st, func(x store.Tx) {
			if ev, _ := x.ActiveEventNear("9yzgez", t0); ev.ID != "evt_new" {
				t.Fatalf("ActiveEventNear = %s, want evt_new", ev.ID)
			}
		})
	}
}

func TestMetricsRecords(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a", "usr_b")
	tx(t, st, func(x store.Tx) {
		x.PutDevice(store.Device{ID: "dev_a", UserID: "usr_a", PublicKey: "k", AttestStatus: "dev", CreatedAt: t0, Platform: "ios"})
		x.PutAttempt(store.Attempt{ID: "att_1", At: t0, UserID: "usr_a", DeviceID: "dev_a", Transport: "uwb", DistanceCM: 4, Outcome: "matched", WaitMS: 120})
		x.PutAttempt(store.Attempt{ID: "att_2", At: t0.Add(time.Hour), UserID: "usr_b", DeviceID: "dev_b", Transport: "ble_ultrasonic", DistanceCM: 400, Outcome: "rejected", Code: "too_far", WaitMS: 30})
		x.PutTap(store.Tap{ID: "tap_2", UserA: "usr_a", UserB: "usr_b", CreatedAt: t0.Add(time.Hour), Geohash: "9yzgez3", PairKey: "pk2"})
		x.PutTap(store.Tap{ID: "tap_1", UserA: "usr_a", UserB: "usr_b", CreatedAt: t0, Geohash: "9yzgez3", PairKey: "pk1"})
		x.PutPropsVote(store.PropsVote{ID: "v1", VoterID: "usr_a", PickedID: "usr_b", PromptID: "p_kind", Week: "2026-W43", CreatedAt: t0})
	})
	tx(t, st, func(x store.Tx) {
		if d, _ := x.Device("dev_a"); d.Platform != "ios" {
			t.Errorf("platform = %q", d.Platform)
		}
		as := x.AttemptsSince(t0.Add(time.Minute))
		if len(as) != 1 || as[0].Code != "too_far" || as[0].DistanceCM != 400 || as[0].WaitMS != 30 {
			t.Errorf("AttemptsSince = %+v", as)
		}
		if ts := x.TapsSince(t0); len(ts) != 2 || ts[0].ID != "tap_2" { // insertion order, not timestamp order
			t.Errorf("TapsSince = %v", ids(ts))
		}
		if n := x.PropsVotesSince(t0); n != 1 {
			t.Errorf("PropsVotesSince = %d", n)
		}
		x.DeleteUser("usr_b")
	})
	tx(t, st, func(x store.Tx) {
		if as := x.AttemptsSince(t0); len(as) != 1 || as[0].UserID != "usr_a" {
			t.Errorf("deleted user's attempts remain: %+v", as)
		}
	})
}

func TestGamePlayersAndOutbreaks(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a", "usr_b", "usr_c")
	tx(t, st, func(x store.Tx) {
		u, _ := x.User("usr_c")
		u.GameOptOut = true
		x.PutUser(u)
		x.PutGamePlayer(store.GamePlayer{UserID: "usr_a", Week: "2026-W50", State: store.GameZombie, PatientZero: true, Bites: 1, UpdatedAt: t0})
		x.PutGamePlayer(store.GamePlayer{UserID: "usr_b", Week: "2026-W50", State: store.GameZombie, TurnedBy: "usr_a",
			LastTapID: "tap_1", LastEvent: "bitten", LastOther: "usr_a", UpdatedAt: t0})
		x.PutGamePlayer(store.GamePlayer{UserID: "usr_b", Week: "2026-W49", State: store.GameHuman, Allies: []string{"usr_a", "usr_c"}, UpdatedAt: t0})
		x.PutOutbreak("2026-W50", "9yzgd", t0)
		x.PutOutbreak("2026-W50", "9yzgd", t0) // idempotent
	})
	tx(t, st, func(x store.Tx) {
		if u, _ := x.User("usr_c"); !u.GameOptOut {
			t.Error("opt-out lost")
		}
		p, ok := x.GamePlayer("usr_b", "2026-W50")
		if !ok || p.State != store.GameZombie || p.TurnedBy != "usr_a" || p.LastEvent != "bitten" || p.LastTapID != "tap_1" {
			t.Errorf("GamePlayer = %+v %v", p, ok)
		}
		if _, ok := x.GamePlayer("usr_c", "2026-W50"); ok {
			t.Error("player found who never played")
		}
		if ps := x.GamePlayers("2026-W50", []string{"usr_a", "usr_b", "usr_c"}); len(ps) != 2 {
			t.Errorf("GamePlayers = %+v", ps)
		}
		if h := x.GameHistory("usr_b"); len(h) != 2 || h[0].Week != "2026-W50" || len(h[1].Allies) != 2 {
			t.Errorf("GameHistory = %+v", h)
		}
		if !x.OutbreakStarted("2026-W50", "9yzgd") || x.OutbreakStarted("2026-W51", "9yzgd") || x.OutbreakStarted("2026-W50", "9yzge") {
			t.Error("OutbreakStarted wrong")
		}
		x.DeleteUser("usr_a")
	})
	tx(t, st, func(x store.Tx) {
		if _, ok := x.GamePlayer("usr_a", "2026-W50"); ok {
			t.Error("deleted user's game row remains")
		}
		p, _ := x.GamePlayer("usr_b", "2026-W50")
		if p.TurnedBy != "" || p.LastOther != "" {
			t.Errorf("deleted user still named: %+v", p)
		}
		if h, _ := x.GamePlayer("usr_b", "2026-W49"); len(h.Allies) != 1 || h.Allies[0] != "usr_c" {
			t.Errorf("deleted user still an ally: %+v", h.Allies)
		}
	})
}

func TestRadarPresenceAndPings(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a", "usr_b", "usr_c")
	tx(t, st, func(x store.Tx) {
		x.PutPresence(store.Presence{UserID: "usr_a", DeviceID: "dev_a", Geohash: "9yzgez3k", Lat: 38.6247, Lon: -90.1848, UpdatedAt: t0})
		x.PutPresence(store.Presence{UserID: "usr_b", DeviceID: "dev_b", Geohash: "9yzgez3m", Lat: 38.6249, Lon: -90.1846, UpdatedAt: t0})
		x.PutPresence(store.Presence{UserID: "usr_c", DeviceID: "dev_c", Geohash: "9yzgez3k", Lat: 40.7, Lon: -74.0, UpdatedAt: t0})                        // far away
		x.PutPresence(store.Presence{UserID: "usr_a", DeviceID: "dev_a", Geohash: "9yzgez3k", Lat: 38.6247, Lon: -90.1848, UpdatedAt: t0.Add(time.Second)}) // refresh
		x.PutPing(store.Ping{From: "usr_a", To: "usr_b", DeviceID: "dev_a", CreatedAt: t0})
		x.PutPing(store.Ping{From: "usr_c", To: "usr_b", DeviceID: "dev_c", CreatedAt: t0.Add(-time.Hour)})
	})
	tx(t, st, func(x store.Tx) {
		near := x.PresenceNear(38.6, 38.7, -90.2, -90.1, t0)
		if len(near) != 2 || near[0].UserID != "usr_a" || near[1].UserID != "usr_b" {
			t.Fatalf("near = %+v", near)
		}
		if p, _ := x.Presence("usr_a"); !p.UpdatedAt.Equal(t0.Add(time.Second)) || p.DeviceID != "dev_a" {
			t.Fatalf("presence = %+v", p)
		}
		if got := x.PresenceNear(38.6, 38.7, -90.2, -90.1, t0.Add(500*time.Millisecond)); len(got) != 1 {
			t.Fatalf("only a is fresh: %+v", got)
		}
		if got := x.PingsTo("usr_b", t0.Add(-time.Minute)); len(got) != 1 || got[0].From != "usr_a" {
			t.Fatalf("pings to b = %+v", got)
		}
		if got := x.PingsFrom("usr_a", t0.Add(-time.Minute)); len(got) != 1 {
			t.Fatalf("pings from a = %+v", got)
		}
		p, ok := x.Ping("usr_a", "usr_b")
		if !ok {
			t.Fatal("ping a->b missing")
		}
		p.ChatID = "cht_1"
		x.PutPing(p)
	})
	tx(t, st, func(x store.Tx) {
		if p, _ := x.Ping("usr_a", "usr_b"); p.ChatID != "cht_1" {
			t.Fatalf("tap id not saved: %+v", p)
		}
		x.PruneRadar(t0.Add(-time.Minute)) // drops c's old ping only
		if _, ok := x.Ping("usr_c", "usr_b"); ok {
			t.Fatal("old ping survived prune")
		}
		x.DeleteUser("usr_b")
	})
	tx(t, st, func(x store.Tx) {
		if _, ok := x.Ping("usr_a", "usr_b"); ok {
			t.Fatal("ping to a deleted user survived")
		}
		if _, ok := x.Presence("usr_b"); ok {
			t.Fatal("deleted user's presence survived")
		}
		x.DeletePresence("usr_a")
		if _, ok := x.Presence("usr_a"); ok {
			t.Fatal("presence not deleted")
		}
	})
}

func TestChats(t *testing.T) {
	st := storetest.New(t)
	seedUsers(t, st, "usr_a", "usr_b", "usr_c")
	tx(t, st, func(x store.Tx) {
		x.PutChat(store.Chat{ID: "cht_1", UserA: "usr_a", UserB: "usr_b", DeviceA: "d_a", DeviceB: "d_b", Geohash: "9yzgez3", CreatedAt: t0, UpdatedAt: t0})
		x.PutChat(store.Chat{ID: "cht_2", UserA: "usr_a", UserB: "usr_c", CreatedAt: t0, UpdatedAt: t0.Add(time.Minute), Kept: true})
		x.PutMessage(store.Message{ChatID: "cht_1", Seq: 1, From: "usr_a", Text: "hi", At: t0})
		x.PutMessage(store.Message{ChatID: "cht_1", Seq: 2, From: "usr_b", Text: "hey", At: t0})
		c, _ := x.Chat("cht_1")
		c.LastSeq, c.ConnectA = 2, true
		x.PutChat(c)
	})
	tx(t, st, func(x store.Tx) {
		c, ok := x.OpenChatBetween("usr_b", "usr_a")
		if !ok || c.ID != "cht_1" || c.LastSeq != 2 || !c.ConnectA || c.ConnectB || c.Geohash != "9yzgez3" {
			t.Fatalf("open chat = %+v %v", c, ok)
		}
		if got := x.ChatsOf("usr_a"); len(got) != 2 || got[0].ID != "cht_2" {
			t.Fatalf("chats of a, newest first: %+v", got)
		}
		if m := x.Messages("cht_1", 1); len(m) != 1 || m[0].Text != "hey" || m[0].From != "usr_b" {
			t.Fatalf("messages after 1 = %+v", m)
		}
		c, _ = x.Chat("cht_1")
		c.ClosedBy = "usr_b"
		x.PutChat(c)
	})
	tx(t, st, func(x store.Tx) {
		if _, ok := x.OpenChatBetween("usr_a", "usr_b"); ok {
			t.Fatal("a left chat is not open")
		}
		if got := x.ChatsOf("usr_b"); len(got) != 0 {
			t.Fatalf("b has no open chats: %+v", got)
		}
		x.PruneChats(t0.Add(time.Hour)) // cht_1 goes, the kept cht_2 stays
		if _, ok := x.Chat("cht_1"); ok {
			t.Fatal("stale chat survived prune")
		}
		if len(x.Messages("cht_1", 0)) != 0 {
			t.Fatal("pruned chat's messages survived")
		}
		if _, ok := x.Chat("cht_2"); !ok {
			t.Fatal("kept chat was pruned")
		}
		x.DeleteUser("usr_c")
	})
	tx(t, st, func(x store.Tx) {
		if _, ok := x.Chat("cht_2"); ok {
			t.Fatal("a deleted user's chat survived")
		}
	})
}
