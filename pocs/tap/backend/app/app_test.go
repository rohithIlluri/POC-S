package app

import (
	"testing"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store/storetest"
)

// Every instance sharing a database must end up with the same receipt key.
func TestReceiptKeyCreatedOnceInTheStore(t *testing.T) {
	t.Setenv("TAP_RECEIPT_KEY", "")
	st := storetest.New(t)
	k1, err := loadReceiptKey(st)
	if err != nil {
		t.Fatal(err)
	}
	k2, err := loadReceiptKey(st)
	if err != nil {
		t.Fatal(err)
	}
	if !k1.Equal(k2) {
		t.Fatal("a second instance got a different receipt key")
	}
}

func TestReceiptKeyFromEnvironment(t *testing.T) {
	key, err := newReceiptKey()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("TAP_RECEIPT_KEY", key)
	if _, err := loadReceiptKey(storetest.New(t)); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TAP_RECEIPT_KEY", "not-a-key")
	if _, err := loadReceiptKey(storetest.New(t)); err == nil {
		t.Fatal("a bad key should be an error")
	}
}
