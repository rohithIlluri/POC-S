package store_test

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store/storetest"
)

var t0 = time.Date(2026, 12, 12, 20, 0, 0, 0, time.UTC)

func tx(t *testing.T, st store.Store, fn func(store.Tx)) {
	t.Helper()
	if err := st.Tx(func(x store.Tx) error { fn(x); return nil }); err != nil {
		t.Fatalf("%s tx: %v", storetest.Kind(), err)
	}
}

func TestPresence(t *testing.T) {
	st := storetest.New(t)
	tx(t, st, func(x store.Tx) {
		x.PutPresence(store.Presence{Device: "a", SignKey: "ka", BoxKey: "ba", Bind: "sa", Name: "Ada", Geohash: "9yzgez3k", Lat: 38.6247, Lon: -90.1848, UpdatedAt: t0})
		x.PutPresence(store.Presence{Device: "b", Name: "Ben", Geohash: "9yzgez3m", Lat: 38.6249, Lon: -90.1846, UpdatedAt: t0})
		x.PutPresence(store.Presence{Device: "c", Name: "Far", Geohash: "dr5regw3", Lat: 40.7, Lon: -74.0, UpdatedAt: t0})
		x.PutPresence(store.Presence{Device: "a", SignKey: "ka", BoxKey: "ba", Bind: "sa", Name: "Ada L", Geohash: "9yzgez3k", Lat: 38.6247, Lon: -90.1848, UpdatedAt: t0.Add(time.Second)})
	})
	tx(t, st, func(x store.Tx) {
		near := x.PresenceNear(38.6, 38.7, -90.2, -90.1, t0)
		if len(near) != 2 || near[0].Device != "a" || near[0].Name != "Ada L" || near[0].BoxKey != "ba" || near[1].Device != "b" {
			t.Fatalf("near = %+v", near)
		}
		if got := x.PresenceNear(38.6, 38.7, -90.2, -90.1, t0.Add(500*time.Millisecond)); len(got) != 1 {
			t.Fatalf("only a is fresh: %+v", got)
		}
		x.DeletePresence("a")
		x.Forget(t0.Add(time.Minute), t0, t0, t0) // drops b's stale presence too
		if got := x.PresenceNear(-90, 90, -180, 180, time.Time{}); len(got) != 0 {
			t.Fatalf("presence should be gone: %+v", got)
		}
	})
}

func TestMailIsEmptiedOnDelivery(t *testing.T) {
	st := storetest.New(t)
	tx(t, st, func(x store.Tx) {
		x.PutMail(store.Mail{To: "b", From: "a", FromKey: "ka", Payload: "one", CreatedAt: t0})
		x.PutMail(store.Mail{To: "b", From: "a", FromKey: "ka", Payload: "two", CreatedAt: t0.Add(time.Second)})
		x.PutMail(store.Mail{To: "c", From: "a", FromKey: "ka", Payload: "other", CreatedAt: t0})
	})
	tx(t, st, func(x store.Tx) {
		got := x.TakeMail("b")
		if len(got) != 2 || got[0].Payload != "one" || got[1].Payload != "two" || got[0].From != "a" || got[0].FromKey != "ka" {
			t.Fatalf("mail = %+v", got)
		}
		if again := x.TakeMail("b"); len(again) != 0 {
			t.Fatalf("delivered mail came back: %+v", again)
		}
		if n := x.SentSince("a", t0); n != 3 {
			t.Fatalf("sent since = %d", n)
		}
		x.Forget(t0, t0.Add(500*time.Millisecond), t0, t0)
		if n := x.SentSince("a", time.Time{}); n != 1 {
			t.Fatalf("after forgetting old mail: %d", n)
		}
		if got := x.TakeMail("c"); len(got) != 0 {
			t.Fatalf("forgotten mail delivered: %+v", got)
		}
	})
}

func TestReports(t *testing.T) {
	st := storetest.New(t)
	tx(t, st, func(x store.Tx) {
		x.PutReport("a", "z", "", t0)
		x.PutReport("a", "z", "", t0.Add(time.Hour)) // the same reporter twice counts once
		x.PutReport("b", "z", "", t0)
		x.PutReport("c", "y", "", t0)
	})
	tx(t, st, func(x store.Tx) {
		if n := x.Reporters("z", t0, 2); n != 2 {
			t.Fatalf("reporters of z = %d", n)
		}
		x.Forget(t0, t0, t0.Add(time.Minute), t0)
		if n := x.Reporters("z", time.Time{}, 2); n != 1 {
			t.Fatalf("after 24 h only the refreshed report stays: %d", n)
		}
	})
}

// Many phones sending to one phone while it polls: every envelope is
// delivered exactly once, never twice and never lost.
func TestMailUnderConcurrencyIsDeliveredExactlyOnce(t *testing.T) {
	st := storetest.New(t)
	const senders, each = 8, 15
	var wg sync.WaitGroup
	for s := 0; s < senders; s++ {
		wg.Add(1)
		go func(s int) {
			defer wg.Done()
			for i := 0; i < each; i++ {
				err := st.Tx(func(x store.Tx) error {
					x.PutMail(store.Mail{To: "b", From: fmt.Sprintf("s%d", s), FromKey: "k", Payload: fmt.Sprintf("%d-%d", s, i), CreatedAt: t0})
					return nil
				})
				if err != nil {
					t.Errorf("send: %v", err)
				}
			}
		}(s)
	}
	var mu sync.Mutex
	got := map[string]int{}
	stop := make(chan struct{})
	var pollers sync.WaitGroup
	for p := 0; p < 3; p++ { // three tabs' worth of polling
		pollers.Add(1)
		go func() {
			defer pollers.Done()
			for {
				var taken []string
				err := st.Tx(func(x store.Tx) error {
					taken = taken[:0] // a retried transaction starts over
					for _, m := range x.TakeMail("b") {
						taken = append(taken, m.Payload)
					}
					return nil
				})
				if err == nil { // count only what was committed
					mu.Lock()
					for _, k := range taken {
						got[k]++
					}
					mu.Unlock()
				}
				select {
				case <-stop:
					return
				case <-time.After(2 * time.Millisecond):
				}
			}
		}()
	}
	wg.Wait()
	time.Sleep(100 * time.Millisecond)
	close(stop)
	pollers.Wait()
	var last []string
	_ = st.Tx(func(x store.Tx) error { // one last sweep
		last = last[:0]
		for _, m := range x.TakeMail("b") {
			last = append(last, m.Payload)
		}
		return nil
	})
	for _, k := range last {
		got[k]++
	}
	if len(got) != senders*each {
		t.Fatalf("%s: delivered %d of %d", storetest.Kind(), len(got), senders*each)
	}
	for k, n := range got {
		if n != 1 {
			t.Fatalf("%s: %s delivered %d times", storetest.Kind(), k, n)
		}
	}
}

func TestReportsFromOneNetworkCountOnlySoOften(t *testing.T) {
	tx(t, storetest.New(t), func(x store.Tx) {
		for _, r := range []string{"a", "b", "c", "d"} {
			x.PutReport(r, "z", "wifi", t0)
		}
		if n := x.Reporters("z", t0, 2); n != 2 {
			t.Fatalf("four from one network count as %d, want 2", n)
		}
		x.PutReport("e", "z", "lte", t0)
		x.PutReport("f", "z", "", t0)
		x.PutReport("g", "z", "", t0)
		x.PutReport("h", "z", "", t0) // unknown networks are never lumped together
		if n := x.Reporters("z", t0, 2); n != 6 {
			t.Fatalf("got %d, want 6", n)
		}
		if n := x.Reporters("z", t0, 0); n != 8 {
			t.Fatalf("no cap: got %d, want 8", n)
		}
	})
}

func TestTakeCountsWithinAWindow(t *testing.T) {
	st := storetest.New(t)
	take := func(key string, n int, at time.Time) int {
		used, err := st.Take(key, n, time.Minute, at)
		if err != nil {
			t.Fatal(err)
		}
		return used
	}
	if a, b, c := take("k", 1, t0), take("k", 5, t0.Add(30*time.Second)), take("other", 1, t0); a != 1 || b != 6 || c != 1 {
		t.Fatalf("got %d %d %d", a, b, c)
	}
	if n := take("k", 2, t0.Add(time.Minute)); n != 2 {
		t.Fatalf("a new window starts at %d, want 2", n)
	}
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); _, _ = st.Take("busy", 1, time.Minute, t0) }()
	}
	wg.Wait()
	if n := take("busy", 1, t0); n != 41 {
		t.Fatalf("40 at once then one more: %d", n)
	}
}
