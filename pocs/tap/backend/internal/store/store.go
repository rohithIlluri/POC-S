// Package store is Tap's switchboard memory. It holds only short-lived
// rows, never user data:
//
//   - presence: "this device has its radar open, roughly here", for 30 s;
//   - mail: end-to-end encrypted envelopes the server can't read, emptied
//     the moment they're delivered and deleted within minutes;
//   - reports: "device X reported device Y", for 24 hours, so a device
//     several people report drops off the radar;
//   - rates: how much of a limit a phone or network has used, for an hour at
//     most.
//
// Devices are random key fingerprints. No accounts, names (beyond what a
// radar shows while it's open), connections, chats or locations are kept.
package store

import "time"

// Store runs fn as one transaction.
type Store interface {
	Tx(fn func(Tx) error) error
	// CountNear counts presence updated since since inside a lat/lon box. It is
	// deliberately not part of Tx: read inside a serializable transaction, a
	// box this wide would conflict with every phone in the neighbourhood.
	CountNear(minLat, maxLat, minLon, maxLon float64, since time.Time) (int, error)
	// CountNet counts a network's other phones with presence since since.
	CountNet(net, notDevice string, since time.Time) (int, error)
	// Take adds n to a counter that starts over when its window ends, and
	// returns the new total. Like CountNear it stays out of Tx: phones on one
	// network share a counter and mustn't make each other's transactions fail.
	Take(key string, n int, window time.Duration, now time.Time) (int, error)
}

// Presence is a device with its radar open. Lat/Lon are the centre of a
// geohash-8 cell (about 38 x 19 m), never the phone's own fix.
type Presence struct {
	Device    string // fingerprint of the device's signing key
	SignKey   string // the device's public signing key
	BoxKey    string // its public encryption key
	Bind      string // signature by SignKey over BoxKey
	Name      string
	Geohash   string
	Lat, Lon  float64
	Net       string // keyed fingerprint of the network it came from; "" if unknown
	UpdatedAt time.Time
}

// Mail is one encrypted envelope on its way from one device to another.
type Mail struct {
	ID        int64
	To, From  string
	FromKey   string // the sender's public signing key, so the receiver can check who sent it
	Payload   string // opaque to the server; emptied on delivery
	CreatedAt time.Time
}

// Tx is everything the server may do inside a transaction. Getters return
// copies; changes take effect only through the Put methods.
type Tx interface {
	PutPresence(Presence)
	DeletePresence(device string)
	PresenceOf(device string) (Presence, bool)
	// PresenceNear lists presence updated since since inside a lat/lon box.
	PresenceNear(minLat, maxLat, minLon, maxLon float64, since time.Time) []Presence

	PutMail(Mail)
	// TakeMail returns the undelivered mail for a device, oldest first, and
	// empties it.
	// It stops at maxBytes of payload, oldest first; the rest waits for the next call.
	TakeMail(to string, maxBytes int) []Mail
	SentSince(from string, since time.Time) int

	PutReport(reporter, about, net string, at time.Time)
	// Reporters counts who reported each phone, at most perNet from any one
	// known network (0: no cap). Phones nobody reported are left out. It takes
	// them all at once because a radar asks about everyone near you.
	Reporters(about []string, since time.Time, perNet int) map[string]int

	// Forget deletes presence, mail and reports older than their limits, and
	// counters whose window is over by now.
	Forget(presenceBefore, mailBefore, reportsBefore, now time.Time)
}
