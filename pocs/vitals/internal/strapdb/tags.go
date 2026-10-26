package strapdb

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"time"

	bolt "go.etcd.io/bbolt"
)

// A Tag is something the wearer says about a stretch of time: a coffee, a cigarette, a workout, a stressful call.
// The band cannot know these, and several of them move heart rate without any exercise, so they are kept beside the
// recording and used to explain it. A tag never changes a stored sample.
type Tag struct {
	ID        string `json:"id"`
	StartMs   int64  `json:"start_ms"`
	EndMs     int64  `json:"end_ms"` // equals StartMs for a moment, such as a cup of coffee
	Kind      string `json:"kind"`
	Note      string `json:"note,omitempty"`
	CreatedMs int64  `json:"created_ms"`
}

var bTags = []byte("tags")

// tagKey sorts tags by start time; the id keeps two tags that start together apart.
func tagKey(t Tag) []byte {
	k := make([]byte, 8, 8+len(t.ID))
	binary.BigEndian.PutUint64(k, uint64(t.StartMs))
	return append(k, t.ID...)
}

// PutTag stores a tag. Storing a tag with the same id and start again replaces it.
func (d *DB) PutTag(t Tag) error {
	v, err := json.Marshal(t)
	if err != nil {
		return err
	}
	return d.update(func(tx *bolt.Tx) error { return tx.Bucket(bTags).Put(tagKey(t), v) })
}

// DeleteTag removes the tag with this id and reports whether there was one.
func (d *DB) DeleteTag(id string) (found bool, err error) {
	err = d.update(func(tx *bolt.Tx) error {
		bk := tx.Bucket(bTags)
		c := bk.Cursor()
		for k, v := c.First(); k != nil; k, v = c.Next() {
			var t Tag
			if json.Unmarshal(v, &t) == nil && t.ID == id {
				found = true
				return c.Delete()
			}
		}
		return nil
	})
	return found, err
}

// Tags returns the tags that overlap [from, to), oldest first. There are few of them (a handful a day), so this
// reads every tag that starts before the window ends.
func (d *DB) Tags(from, to time.Time) ([]Tag, error) {
	out := []Tag{}
	err := d.b.View(func(tx *bolt.Tx) error {
		bk := tx.Bucket(bTags)
		if bk == nil {
			return nil
		}
		var end [8]byte
		binary.BigEndian.PutUint64(end[:], uint64(to.UnixMilli()))
		c := bk.Cursor()
		for k, v := c.First(); k != nil && bytes.Compare(k[:8], end[:]) < 0; k, v = c.Next() {
			var t Tag
			if json.Unmarshal(v, &t) != nil {
				continue
			}
			if t.EndMs >= from.UnixMilli() {
				out = append(out, t)
			}
		}
		return nil
	})
	return out, err
}
