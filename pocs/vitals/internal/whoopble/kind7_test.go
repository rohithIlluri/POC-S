package whoopble

import (
	"encoding/hex"
	"testing"
)

// A real version-24 / kind-7 record from the strap (HR 97, no beat intervals).
const kind7Record = "2f1807614d2e0062b0da6af82780542c01610000000000000000000071e606ce7c212e3ee1dab6beb8ee9dbea40c713f00000000e1dab6beb8ee9dbea40c713f37024f02740353023301500b010c020c01000000000b00010a4a000000000000"

func TestKind7IsReadAsAHeartRecord(t *testing.T) {
	b, _ := hex.DecodeString(kind7Record)
	if !HasHeartLayout(b) {
		t.Fatal("version 24 / kind 7 should be a heart layout")
	}
	h, ok := DecodeHistoryFull(b)
	if !ok || h.HR != 97 || h.Kind != KindWarm {
		t.Fatalf("got %+v ok=%v, want HR 97 kind 7", h, ok)
	}
	x, ok := DecodeHistoryExtras(b)
	if !ok || x.Kind != KindWarm {
		t.Fatalf("extras %+v ok=%v", x, ok)
	}
	if _, _, ok := DecodeHistory(b); !ok {
		t.Error("the importer path must keep kind-7 samples")
	}
	b[2] = 6 // an unseen kind is still refused
	if HasHeartLayout(b) {
		t.Error("kind 6 has not been checked and must stay raw")
	}
}

// Two version-24 records in the same whole second differ only in the sub-second counter; the exact time must tell
// them apart, or the second record's sample overwrites the first.
func TestVersion24RecordsInOneSecondHaveDifferentTimes(t *testing.T) {
	mk := func(ticks uint16) []byte {
		b := make([]byte, 96)
		b[0], b[1], b[2] = 0x2F, 24, 5
		b[7], b[8], b[9], b[10] = 0x00, 0xE1, 0xF5, 0x69 // some whole second
		b[11], b[12] = byte(ticks), byte(ticks>>8)
		b[17] = 60
		return b
	}
	a, _, ok1 := DecodeHistory(mk(3000))
	c, _, ok2 := DecodeHistory(mk(30000))
	if !ok1 || !ok2 {
		t.Fatal("not decoded")
	}
	if !a.Time.Before(c.Time) || c.Time.Sub(a.Time) < 500*1e6 {
		t.Errorf("times %v and %v: the sub-second counter was ignored", a.Time, c.Time)
	}
}
