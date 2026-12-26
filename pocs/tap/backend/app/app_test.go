package app

import "testing"

func TestBlockedReadsFullPhoneIDsOnly(t *testing.T) {
	a, b := "AAAAAAAAAAAAAAAAAAAAAA", "bbbbbbbbbbbbbbbbbbbb_-"
	got := blocked(" " + a + ",\n" + b + ", tooshort,")
	if len(got) != 2 || !got[a] || !got[b] {
		t.Fatalf("got %v", got)
	}
	if len(blocked("")) != 0 {
		t.Fatal("nothing set, nobody blocked")
	}
}
