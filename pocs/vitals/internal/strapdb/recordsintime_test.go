package strapdb

import (
	"encoding/binary"
	"sort"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

// body builds a minimal history record body: type, version, kind, record number at [3:7], unix seconds at [7:11].
func body(ver, kind byte, number uint32, unix uint32) []byte {
	b := make([]byte, 96)
	b[0], b[1], b[2] = 0x2F, ver, kind
	binary.LittleEndian.PutUint32(b[3:], number)
	binary.LittleEndian.PutUint32(b[7:], unix)
	return b
}

// fill stores n heart records (version 24) at perSecond per second starting at record number first.
func fill(t *testing.T, d *DB, first uint32, start time.Time, n, perSecond int) {
	t.Helper()
	var recs []Record
	for i := 0; i < n; i++ {
		num := first + uint32(i)
		recs = append(recs, Record{Number: num, Body: body(24, 5, num, uint32(start.Unix())+uint32(i/perSecond))})
	}
	if err := d.PutRecords(recs); err != nil {
		t.Fatal(err)
	}
}

func collect(t *testing.T, d *DB, from, to time.Time) []uint32 {
	t.Helper()
	var got []uint32
	if err := d.RecordsInTime(from, to, func(r Record) bool { got = append(got, r.Number); return true }); err != nil {
		t.Fatal(err)
	}
	sort.Slice(got, func(i, j int) bool { return got[i] < got[j] })
	return got
}

// The strap numbers heart records and pulse records with separate counters, so record numbers do not rise
// with time across the bucket. The index must still return exactly the records in the window.
func TestRecordsInTimeWithTwoRecordSeriesAndSeparateCounters(t *testing.T) {
	d := open(t)
	start := time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC)
	fill(t, d, 3_000_000, start, 40000, 1) // heart records, numbers in the millions
	var pulse []Record                     // pulse records: low numbers, one per second for 40 s every 20 minutes
	for burst := 0; burst < 30; burst++ {
		for i := 0; i < 40; i++ {
			num := uint32(1200 + burst*40 + i)
			pulse = append(pulse, Record{Number: num, Body: body(25, 0, num, uint32(start.Add(time.Duration(burst)*20*time.Minute+time.Duration(i)*time.Second).Unix()))})
		}
	}
	if err := d.PutRecords(pulse); err != nil {
		t.Fatal(err)
	}

	got := collect(t, d, start.Add(10*time.Minute), start.Add(25*time.Minute))
	heart, pulses := 0, 0
	for _, n := range got {
		if n >= 3_000_000 {
			heart++
		} else {
			pulses++
		}
	}
	if heart != 900 || pulses != 40 { // 15 min of heart records, and the pulse burst that starts at 20 min
		t.Fatalf("%d heart + %d pulse records, want 900 + 40", heart, pulses)
	}
	if n := len(collect(t, d, start.Add(72*time.Hour), start.Add(73*time.Hour))); n != 0 {
		t.Errorf("a window past the data returned %d records", n)
	}
	if n := len(collect(t, d, start.Add(-72*time.Hour), start.Add(-71*time.Hour))); n != 0 {
		t.Errorf("a window before the data returned %d records", n)
	}
	// the exact edges: [from, to) includes from and excludes to
	if n := len(collect(t, d, start.Add(5*time.Minute), start.Add(5*time.Minute+10*time.Second))); n != 10 {
		t.Errorf("a 10 s window returned %d heart records, want 10", n)
	}
}

func TestRecordsInTimeHandlesTwoRecordsInTheSameSecond(t *testing.T) {
	d := open(t)
	start := time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC)
	fill(t, d, 1, start, 30000, 2) // two records per second: a minute holds 120
	if n := len(collect(t, d, start.Add(5*time.Minute), start.Add(6*time.Minute))); n != 120 {
		t.Errorf("%d records in a minute, want 120", n)
	}
}

// A database written before the index existed (or a damaged index) must repair itself on open.
func TestTimeIndexIsRebuiltFromTheRecordsWhenMissing(t *testing.T) {
	dir := t.TempDir()
	d, err := Open(dir, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC)
	fill(t, d, 100, start, 5000, 1)
	want := collect(t, d, start.Add(time.Minute), start.Add(3*time.Minute))
	// wipe the index, as an older database would not have one
	if err := d.b.Update(func(tx *bolt.Tx) error {
		if err := tx.DeleteBucket(bTimeIdx); err != nil {
			return err
		}
		_, err := tx.CreateBucket(bTimeIdx)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := collect(t, d, start.Add(time.Minute), start.Add(3*time.Minute)); len(got) != 0 {
		t.Fatalf("expected the wiped index to find nothing, found %d", len(got))
	}
	d.Close()
	d2, err := Open(dir, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	defer d2.Close()
	got := collect(t, d2, start.Add(time.Minute), start.Add(3*time.Minute))
	if len(got) != len(want) || len(got) != 120 {
		t.Errorf("after reopening: %d records, want %d (120)", len(got), len(want))
	}
}

func TestStoringTheSameRecordsTwiceLeavesTheIndexUnchanged(t *testing.T) {
	d := open(t)
	start := time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC)
	fill(t, d, 50, start, 600, 1)
	fill(t, d, 50, start, 600, 1)
	if n := len(collect(t, d, start, start.Add(10*time.Minute))); n != 600 {
		t.Errorf("%d records after storing the same 600 twice", n)
	}
}

func TestRawBodiesTailReturnsTheNewestInOrder(t *testing.T) {
	d := open(t)
	var other [][]byte
	for i := 0; i < 10; i++ {
		other = append(other, []byte{0x32, byte(i)})
	}
	if err := d.SaveBurst(nil, nil, other, SyncState{}); err != nil {
		t.Fatal(err)
	}
	var got []byte
	d.RawBodiesTail(4, func(b []byte) bool { got = append(got, b[1]); return true })
	if string(got) != string([]byte{6, 7, 8, 9}) {
		t.Errorf("tail = %v, want the newest four oldest-first", got)
	}
}

// A record stamped in a minute it does not belong to (the strap's clock read hours behind for a few minutes) must
// not widen that minute's range over tens of thousands of real records: reads would walk them all and return them
// again for every such minute.
func TestAMisStampedRecordDoesNotWidenAMinutesRange(t *testing.T) {
	d := open(t)
	start := time.Date(2026, 10, 24, 22, 0, 0, 0, time.UTC)
	fill(t, d, 100_000, start, 20000, 1) // real records, one a second
	var bad []Record                     // numbers far above, stamped inside the first minute again
	for i := 0; i < 3; i++ {
		num := uint32(900_000 + i)
		bad = append(bad, Record{Number: num, Body: body(24, 5, num, uint32(start.Add(time.Duration(10+i)*time.Second).Unix()))})
	}
	if err := d.PutRecords(bad); err != nil {
		t.Fatal(err)
	}
	got := collect(t, d, start, start.Add(6*time.Hour))
	if len(got) != 20003 {
		t.Fatalf("got %d records in the window, want 20003 (each exactly once)", len(got))
	}
	seen := map[uint32]bool{}
	for _, n := range got {
		if seen[n] {
			t.Fatalf("record %d returned twice", n)
		}
		seen[n] = true
	}
}
