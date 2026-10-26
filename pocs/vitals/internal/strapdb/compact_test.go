package strapdb

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCompactKeepsEverythingAndKeepsTheOriginal(t *testing.T) {
	dir := t.TempDir()
	d, err := Open(dir, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 11, 8, 0, 0, 0, 0, time.UTC)
	var samples []Sample
	var recs []Record
	for i := 0; i < 4000; i++ {
		samples = append(samples, Sample{Time: start.Add(time.Duration(i) * time.Second), HR: uint8(55 + i%40), RR: []uint16{900, 910}, Source: History})
		recs = append(recs, Record{Number: uint32(500 + i), Body: make([]byte, 96)})
	}
	if err := d.SaveBurst(recs, samples, [][]byte{{0x32, 1, 2}}, SyncState{LastRecord: 4499}); err != nil {
		t.Fatal(err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}

	res, err := Compact(dir)
	if err != nil {
		t.Fatal(err)
	}
	if res.Backup == "" || res.After == 0 || res.After > res.Before {
		t.Errorf("result %+v: the compacted file should not be larger", res)
	}
	if _, err := os.Stat(res.Backup); err != nil {
		t.Errorf("the original was not kept: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, FileName+".compacting")); err == nil {
		t.Error("a temporary file was left behind")
	}

	d2, err := Open(dir, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	defer d2.Close()
	if n, _ := d2.CountSamples(start, start.Add(24*time.Hour)); n != 4000 {
		t.Errorf("%d samples after compaction, want 4000", n)
	}
	if body, ok, _ := d2.Record(4499); !ok || len(body) != 96 {
		t.Errorf("record 4499 missing or damaged after compaction")
	}
	if st, _ := d2.SyncState(); st.LastRecord != 4499 {
		t.Errorf("sync state lost: %+v", st)
	}
	if n, _ := d2.RawPackets(); n != 1 {
		t.Errorf("%d raw packets after compaction, want 1", n)
	}
}

func TestCompactRefusesWhileTheDatabaseIsOpen(t *testing.T) {
	dir := t.TempDir()
	d, err := Open(dir, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	before, _ := os.ReadFile(filepath.Join(dir, FileName))
	if _, err := Compact(dir); err == nil {
		t.Fatal("compaction ran against a database another handle holds open")
	}
	after, _ := os.ReadFile(filepath.Join(dir, FileName))
	if len(before) != len(after) {
		t.Error("the database changed even though compaction was refused")
	}
}
