package app

import (
	"bytes"
	"testing"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store/storetest"
)

// Every instance sharing a database must end up with the same secrets.
func TestSecretsCreatedOnceInTheStore(t *testing.T) {
	t.Setenv("TAP_PHONE_SALT", "")
	t.Setenv("TAP_RECEIPT_KEY", "")
	st := storetest.New(t)
	salt1, key1, err := loadSecrets(st)
	if err != nil {
		t.Fatal(err)
	}
	salt2, key2, err := loadSecrets(st)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(salt1, salt2) || !key1.Equal(key2) {
		t.Fatal("a second instance got different secrets")
	}
}

func TestSecretsFromEnvironment(t *testing.T) {
	salt, key, err := newSecrets()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("TAP_PHONE_SALT", salt)
	t.Setenv("TAP_RECEIPT_KEY", key)
	got, _, err := loadSecrets(storetest.New(t))
	if err != nil || len(got) != 32 {
		t.Fatalf("%v %d", err, len(got))
	}
	t.Setenv("TAP_RECEIPT_KEY", "")
	if _, _, err := loadSecrets(storetest.New(t)); err == nil {
		t.Fatal("half the secrets should be an error")
	}
}
