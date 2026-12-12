// Package store holds Tap's data model behind a transactional interface.
//
// The MVP ships an in-memory implementation so the whole system runs with
// `go run`; the pilot swaps in Postgres (then Spanner) by implementing the
// same Tx interface, without touching the services.
package store

import (
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/protocol"
)

type User struct {
	ID          string    `json:"id"`
	DisplayName string    `json:"display_name"`
	PhotoURL    string    `json:"photo_url,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
	Frozen      bool      `json:"frozen,omitempty"`       // tapping disabled after repeat reports
	GameOptOut  bool      `json:"game_opt_out,omitempty"` // sits out Outbreak: their taps never bite, cure or count
}

type Device struct {
	ID           string    `json:"id"`
	UserID       string    `json:"user_id"`
	PublicKey    string    `json:"public_key"`
	AttestStatus string    `json:"attest_status"`
	Platform     string    `json:"platform,omitempty"` // ios | android | web | sim
	CreatedAt    time.Time `json:"created_at"`
}

type Nonce struct {
	Value    string
	DeviceID string
	IssuedAt time.Time
	Used     bool
}

// PendingClaim is the first half of a handshake, held until its partner
// arrives or the wait window closes.
type PendingClaim struct {
	PairKey    string
	UserID     string
	Claim      protocol.Claim
	IssuedAt   time.Time // server time the claim's nonce was issued
	ReceivedAt time.Time
}

// Tap is one accepted handshake. Repeat taps of an existing connection are
// separate rows: the north-star metric counts taps, not edges.
type Tap struct {
	ID        string
	UserA     string // UserA < UserB
	UserB     string
	DeviceA   string
	DeviceB   string
	CreatedAt time.Time
	Geohash   string
	EventID   string
	PairKey   string
	Receipt   protocol.Receipt
	Signature string
}

type EdgeStatus string

const (
	EdgeActive     EdgeStatus = "active"
	EdgeRemovedByA EdgeStatus = "removed_by_a"
	EdgeRemovedByB EdgeStatus = "removed_by_b"
)

// Edge is the connection between two users; it exists only through taps.
type Edge struct {
	UserA      string
	UserB      string
	CreatedAt  time.Time
	FirstTapID string
	LastTapAt  time.Time
	TapCount   int
	Status     EdgeStatus
}

// EdgeMeta is one side's private view of an edge.
type EdgeMeta struct {
	OwnerID   string
	OtherID   string
	Note      string
	HidePlace bool
}

type Event struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Geohash6 string    `json:"geohash6"`
	Start    time.Time `json:"start"`
	End      time.Time `json:"end"`
	TapCount int       `json:"tap_count"`
	Members  []string  `json:"-"`
}

type Report struct {
	ID         string
	ReporterID string
	SubjectID  string
	Reason     string
	CreatedAt  time.Time
}

// Attempt records how one claim request ended, for pilot metrics: the
// success rate by failure code and channel is what Phase 0 and the pilot
// are judged on.
type Attempt struct {
	ID         string
	At         time.Time
	UserID     string
	DeviceID   string
	Transport  string
	DistanceCM int
	Outcome    string // matched | retry | expired | rejected
	Code       string // the error code when rejected
	WaitMS     int64  // from receiving the claim to answering it
}

// PropsPoll is one question in a weekly Props round: a curated prompt and
// up to four of the user's connections to pick from.
type PropsPoll struct {
	PromptID string   `json:"prompt_id"`
	Options  []string `json:"options"`  // user ids
	Answered bool     `json:"answered"` // picked or skipped; the pick itself lives only in PropsVote
}

type PropsRound struct {
	UserID    string
	Week      string // ISO week, e.g. 2026-W43
	CreatedAt time.Time
	Polls     []PropsPoll
}

// PropsVote is one real pick. The voter is stored so removals and
// deletions can be honoured, and is never returned by any API.
type PropsVote struct {
	ID        string
	VoterID   string
	PickedID  string
	PromptID  string
	Week      string
	EventID   string // event of the voter–picked edge's first tap, for the hint
	CreatedAt time.Time
}

// Relay carries the second half of a QR tap: the phone that scanned a QR
// code posts its nonce and ephemeral key for the phone that showed it. It is
// transport only; the signed claims still prove the handshake.
type Relay struct {
	ToNonce   string // the nonce in the QR code
	FromUser  string
	Nonce     string
	EphPub    string
	Geohash   string // the scanner's rough location, for a showing phone that has none
	CreatedAt time.Time
}

// Presence says a user has the radar open, and roughly where: the centre
// of a geohash-8 cell (about 38 x 19 m), never the phone's own fix.
type Presence struct {
	UserID    string
	DeviceID  string
	Geohash   string // 8 characters
	Lat, Lon  float64
	UpdatedAt time.Time
}

// Ping is one person asking another on the radar to chat. A ping back
// opens the chat; ChatID is set on both once it has.
type Ping struct {
	From, To  string
	DeviceID  string // the sender's device
	CreatedAt time.Time
	ChatID    string
}

// Chat is a text conversation between two people. It starts as a pair of
// strangers on the radar and disappears when either leaves, unless both
// pressed Connect: then they're connected and the chat is Kept.
type Chat struct {
	ID                 string
	UserA, UserB       string // in Pair order
	DeviceA, DeviceB   string
	Geohash            string // where it started, for the tap Connect makes
	CreatedAt          time.Time
	UpdatedAt          time.Time // last message or change
	ConnectA, ConnectB bool
	Kept               bool   // between connected people: never pruned
	ClosedBy           string // who left; the chat is over
	LastSeq            int
}

// Message is one line of a chat. Seq counts up from 1 within the chat.
type Message struct {
	ChatID string
	Seq    int
	From   string
	Text   string
	At     time.Time
}

// GameState is a player's side in one week of Outbreak.
type GameState string

const (
	GameHuman  GameState = "human"
	GameZombie GameState = "zombie"
	GameImmune GameState = "immune"
)

// GamePlayer is one user's Outbreak state for one ISO week. A user with no
// row for the week is a human who has not tapped yet.
type GamePlayer struct {
	UserID      string    `json:"-"`
	Week        string    `json:"week"`
	State       GameState `json:"state"`
	PatientZero bool      `json:"patient_zero"`
	TurnedBy    string    `json:"-"` // who bit them last; cleared when that account is deleted
	Bites       int       `json:"bites"`
	Cures       int       `json:"cures"`
	Allies      []string  `json:"-"` // distinct non-zombies tapped while human; enough of them make you immune
	LastTapID   string    `json:"-"`
	LastEvent   string    `json:"-"` // what LastTapID did to this player: bit, bitten, cured, cured_by, immune, patient_zero, or ""
	LastOther   string    `json:"-"`
	UpdatedAt   time.Time `json:"-"`
}

// Store runs fn as one transaction. Implementations must make fn's reads
// and writes atomic with respect to other transactions.
type Store interface {
	Tx(fn func(Tx) error) error
}

// Tx is everything the services may do inside a transaction. Getters
// return copies; changes take effect only through the Put methods.
type Tx interface {
	User(id string) (User, bool)
	PutUser(User)
	DeleteUser(id string)

	PutSession(token, userID string, expires time.Time)
	SessionUser(token string, now time.Time) (string, bool)

	Device(id string) (Device, bool)
	DevicesOf(userID string) []Device
	PutDevice(Device)

	Nonce(value string) (Nonce, bool)
	PutNonce(Nonce)

	PruneHandshakes(before time.Time) // drop nonces, pending claims and relays older than before
	Relay(toNonce string) (Relay, bool)
	PutRelay(Relay)
	// Secret returns the server secret named name, storing make() under it
	// first if there is none, so every instance agrees on one value.
	Secret(name string, make func() string) string
	PutPresence(Presence)
	Presence(userID string) (Presence, bool)
	DeletePresence(userID string)
	// PresenceNear lists presence updated since since inside a lat/lon box.
	PresenceNear(minLat, maxLat, minLon, maxLon float64, since time.Time) []Presence
	PutPing(Ping)
	Ping(from, to string) (Ping, bool)
	DeletePing(from, to string)
	PingsTo(userID string, since time.Time) []Ping
	PingsFrom(userID string, since time.Time) []Ping
	PruneRadar(before time.Time) // drop presence and pings older than before

	PutChat(Chat)
	Chat(id string) (Chat, bool)
	OpenChatBetween(a, b string) (Chat, bool) // the pair's chat that nobody has left
	ChatsOf(userID string) []Chat             // open chats, newest activity first
	DeleteChat(id string)                     // and its messages
	PutMessage(Message)
	Messages(chatID string, afterSeq int) []Message // in order
	PruneChats(before time.Time)                    // delete chats not Kept with no activity since before

	PendingClaims(pairKey string) []PendingClaim
	PutPendingClaim(PendingClaim)
	DeletePendingClaim(pairKey, deviceID string)

	TapByPairKey(pairKey string) (Tap, bool)
	Tap(id string) (Tap, bool)
	PutTap(Tap)
	TapsByDeviceSince(deviceID string, since time.Time) int
	TapsNearSince(geohash6 string, since time.Time) []Tap

	Edge(a, b string) (Edge, bool)
	EdgesOf(userID string) []Edge
	PutEdge(Edge)
	Meta(ownerID, otherID string) EdgeMeta
	PutMeta(EdgeMeta)

	Blocked(a, b string) bool // either direction
	PutBlock(blockerID, blockedID string)

	PutReport(Report)
	DistinctReporters(subjectID string) int

	Event(id string) (Event, bool)
	EventsOf(userID string) []Event
	ActiveEventNear(geohash6 string, since time.Time) (Event, bool)
	PutEvent(Event)

	PropsRound(userID, week string) (PropsRound, bool)
	PutPropsRound(PropsRound)
	PutPropsVote(PropsVote)
	PropsVotesFor(pickedID string, since time.Time) []PropsVote // newest first
	PropsVotesSince(since time.Time) int

	GamePlayer(userID, week string) (GamePlayer, bool)
	GamePlayers(week string, userIDs []string) []GamePlayer
	PutGamePlayer(GamePlayer)
	GameHistory(userID string) []GamePlayer // every week the user played, newest first
	OutbreakStarted(week, cell string) bool
	PutOutbreak(week, cell string, at time.Time)

	PutAttempt(Attempt)
	AttemptsSince(since time.Time) []Attempt
	TapsSince(since time.Time) []Tap // in commit order
}

// Pair orders two user ids the way edges and taps store them.
func Pair(a, b string) (string, string) {
	if b < a {
		return b, a
	}
	return a, b
}
