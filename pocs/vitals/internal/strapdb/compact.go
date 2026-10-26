package strapdb

import (
	"fmt"
	"os"
	"path/filepath"
	"time"

	bolt "go.etcd.io/bbolt"
)

// CompactResult says what Compact did.
type CompactResult struct {
	Before, After int64  // file sizes in bytes
	Backup        string // the untouched original, kept next to the database
}

// Compact rewrites dir/strap.db into a fresh file with every page full, checks
// that every bucket still holds the same number of keys, and only then swaps it
// in. The original is kept as strap.db.before-compact-<time> so a bad result can
// be undone by renaming it back. Nothing else may have the database open: a
// running `vitals serve` makes this fail fast with a lock error instead of
// corrupting anything.
func Compact(dir string) (CompactResult, error) {
	var res CompactResult
	path := filepath.Join(dir, FileName)
	src, err := bolt.Open(path, 0o600, &bolt.Options{Timeout: 2 * time.Second, ReadOnly: true})
	if err != nil {
		return res, fmt.Errorf("open %s (is vitals serve still running?): %w", FileName, err)
	}
	closed := false
	defer func() {
		if !closed {
			src.Close()
		}
	}()

	tmp := path + ".compacting"
	_ = os.Remove(tmp)
	dst, err := bolt.Open(tmp, 0o600, &bolt.Options{Timeout: 2 * time.Second})
	if err != nil {
		return res, err
	}
	if err := bolt.Compact(dst, src, 8<<20); err != nil {
		dst.Close()
		os.Remove(tmp)
		return res, fmt.Errorf("compact: %w", err)
	}
	want, err := bucketCounts(src)
	if err != nil {
		dst.Close()
		os.Remove(tmp)
		return res, err
	}
	got, err := bucketCounts(dst)
	if err != nil {
		dst.Close()
		os.Remove(tmp)
		return res, err
	}
	if err := dst.Close(); err != nil {
		os.Remove(tmp)
		return res, err
	}
	for name, n := range want {
		if got[name] != n {
			os.Remove(tmp)
			return res, fmt.Errorf("compacted copy has %d keys in %q, the original has %d: nothing was changed", got[name], name, n)
		}
	}
	src.Close()
	closed = true

	if fi, err := os.Stat(path); err == nil {
		res.Before = fi.Size()
	}
	if fi, err := os.Stat(tmp); err == nil {
		res.After = fi.Size()
	}
	res.Backup = path + ".before-compact-" + time.Now().Format("20060102-150405")
	if err := os.Rename(path, res.Backup); err != nil {
		os.Remove(tmp)
		return res, err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Rename(res.Backup, path) // put the original back
		return res, err
	}
	return res, nil
}

// bucketCounts is the number of keys in each top-level bucket.
func bucketCounts(b *bolt.DB) (map[string]int, error) {
	out := map[string]int{}
	err := b.View(func(tx *bolt.Tx) error {
		return tx.ForEach(func(name []byte, bk *bolt.Bucket) error {
			out[string(name)] = bk.Stats().KeyN
			return nil
		})
	})
	return out, err
}
