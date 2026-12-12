package store_test

import (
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
		x.Forget(t0.Add(time.Minute), t0, t0) // drops b's stale presence too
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
		x.Forget(t0, t0.Add(500*time.Millisecond), t0)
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
		x.PutReport("a", "z", t0)
		x.PutReport("a", "z", t0.Add(time.Hour)) // the same reporter twice counts once
		x.PutReport("b", "z", t0)
		x.PutReport("c", "y", t0)
	})
	tx(t, st, func(x store.Tx) {
		if n := x.Reporters("z", t0); n != 2 {
			t.Fatalf("reporters of z = %d", n)
		}
		x.Forget(t0, t0, t0.Add(time.Minute))
		if n := x.Reporters("z", time.Time{}); n != 1 {
			t.Fatalf("after 24 h only the refreshed report stays: %d", n)
		}
	})
}
