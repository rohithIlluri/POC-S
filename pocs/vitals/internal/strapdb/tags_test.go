package strapdb

import (
	"testing"
	"time"
)

func TestTagsAreStoredFoundByOverlapAndDeleted(t *testing.T) {
	d := open(t)
	base := time.Date(2026, 10, 25, 12, 0, 0, 0, time.UTC)
	at := func(m int) int64 { return base.Add(time.Duration(m) * time.Minute).UnixMilli() }
	for _, tg := range []Tag{
		{ID: "a", StartMs: at(0), EndMs: at(0), Kind: "caffeine"},
		{ID: "b", StartMs: at(30), EndMs: at(90), Kind: "workout", Note: "bike"},
		{ID: "c", StartMs: at(600), EndMs: at(600), Kind: "stress"},
	} {
		if err := d.PutTag(tg); err != nil {
			t.Fatal(err)
		}
	}
	got, err := d.Tags(base.Add(45*time.Minute), base.Add(2*time.Hour)) // inside b, after a, before c
	if err != nil || len(got) != 1 || got[0].ID != "b" || got[0].Note != "bike" {
		t.Fatalf("tags %+v err %v, want just b (a long tag overlaps a window it started before)", got, err)
	}
	all, _ := d.Tags(base.Add(-time.Hour), base.Add(24*time.Hour))
	if len(all) != 3 || all[0].ID != "a" || all[2].ID != "c" {
		t.Fatalf("all %+v, want a, b, c in start order", all)
	}
	if ok, err := d.DeleteTag("b"); !ok || err != nil {
		t.Fatalf("delete b: %v %v", ok, err)
	}
	if ok, _ := d.DeleteTag("b"); ok {
		t.Error("deleting twice should find nothing the second time")
	}
	if left, _ := d.Tags(base.Add(-time.Hour), base.Add(24*time.Hour)); len(left) != 2 {
		t.Errorf("%d tags left, want 2", len(left))
	}
}
