package server

import (
	"crypto/sha256"
	"net/http"
	"slices"
	"time"

	"github.com/rohithIlluri/POC-S/pocs/tap/backend/internal/store"
)

// Outbreak is a weekly zombie tag game played entirely through taps. There
// is no separate game gesture: the tap that connects two people is also the
// move. The rules fit on one screen:
//
//   - Zombie taps a human: the human turns.
//   - Human taps GameAllies different non-zombies: they become immune.
//   - Immune taps a zombie: the zombie is cured, and the cured are immune.
//
// Bites chain, and so do cures: everyone a cure reaches can cure the next
// zombie. Zombies surge early in the week, immunity catches up late, and
// immune is final until Monday.
//
// The first tap of the week in a ~5 km cell (geohash 5) with no zombie in it
// starts the outbreak there: one of the two, picked by a hash of the week and
// their ids, is patient zero, and bites the other on the spot. Every side
// wants to tap someone, so the game pushes the north-star metric instead of
// teaching people to avoid each other.
//
// Moves are resolved by the event worker, in commit order, so a venue burst
// never makes claims conflict over game rows. A user who sits out is never
// bitten, cured or counted, and their taps do nothing to anyone.

const gameCellLen = 5

// weekEnd is when the ISO week holding t ends: the next Monday 00:00 UTC.
func weekEnd(t time.Time) time.Time {
	t = t.UTC()
	day := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
	offset := (8 - int(day.Weekday())) % 7
	if offset == 0 {
		offset = 7
	}
	return day.AddDate(0, 0, offset)
}

func loadPlayer(tx store.Tx, userID, week string) store.GamePlayer {
	if p, ok := tx.GamePlayer(userID, week); ok {
		return p
	}
	return store.GamePlayer{UserID: userID, Week: week, State: store.GameHuman}
}

// zeroScore orders the two players of a seeding tap. It depends only on the
// week and the user id, so neither phone can steer who becomes patient zero.
func zeroScore(week, userID string) [32]byte { return sha256.Sum256([]byte(week + "|" + userID)) }

// playTap applies one committed tap to the game. It is idempotent per tap.
func (s *Server) playTap(tx store.Tx, tp store.Tap) {
	ua, okA := tx.User(tp.UserA)
	ub, okB := tx.User(tp.UserB)
	if !okA || !okB || ua.GameOptOut || ub.GameOptOut || len(tp.Geohash) < gameCellLen {
		return
	}
	week := isoWeek(tp.CreatedAt)
	a, b := loadPlayer(tx, ua.ID, week), loadPlayer(tx, ub.ID, week)
	if a.LastTapID == tp.ID {
		return
	}
	for _, x := range []struct{ me, other *store.GamePlayer }{{&a, &b}, {&b, &a}} {
		x.me.LastTapID, x.me.LastEvent, x.me.LastOther, x.me.UpdatedAt = tp.ID, "", x.other.UserID, tp.CreatedAt
	}

	var zero *store.GamePlayer // patient zero, when this tap starts the outbreak
	cell := tp.Geohash[:gameCellLen]
	if !tx.OutbreakStarted(week, cell) {
		switch {
		case a.State == store.GameZombie || b.State == store.GameZombie:
			tx.PutOutbreak(week, cell, tp.CreatedAt) // it arrived from elsewhere
		case a.State == store.GameHuman || b.State == store.GameHuman:
			zero = &a
			sa, sb := zeroScore(week, a.UserID), zeroScore(week, b.UserID)
			if b.State == store.GameHuman && (a.State != store.GameHuman || slices.Compare(sb[:], sa[:]) < 0) {
				zero = &b
			}
			zero.State, zero.PatientZero, zero.Allies = store.GameZombie, true, nil
			tx.PutOutbreak(week, cell, tp.CreatedAt)
		}
	}

	switch {
	case a.State == store.GameZombie && b.State == store.GameZombie:
		// nothing to bite
	case a.State == store.GameZombie || b.State == store.GameZombie:
		z, o := &a, &b
		if b.State == store.GameZombie {
			z, o = &b, &a
		}
		if o.State == store.GameImmune {
			z.State, z.Allies, z.LastEvent = store.GameImmune, nil, "cured_by"
			o.Cures++
			o.LastEvent = "cured"
		} else {
			o.State, o.TurnedBy, o.Allies, o.LastEvent = store.GameZombie, z.UserID, nil, "bitten"
			z.Bites++
			z.LastEvent = "bit"
			if z == zero {
				z.LastEvent = "patient_zero"
			}
		}
	default:
		for _, x := range []struct{ me, other *store.GamePlayer }{{&a, &b}, {&b, &a}} {
			if x.me.State != store.GameHuman || slices.Contains(x.me.Allies, x.other.UserID) {
				continue
			}
			x.me.Allies = append(x.me.Allies, x.other.UserID)
			if len(x.me.Allies) >= s.cfg.GameAllies {
				x.me.State, x.me.LastEvent = store.GameImmune, "immune"
			}
		}
	}
	tx.PutGamePlayer(a)
	tx.PutGamePlayer(b)
}

type gameCounts struct {
	Human  int `json:"human"`
	Zombie int `json:"zombie"`
	Immune int `json:"immune"`
}

func (c *gameCounts) add(st store.GameState) {
	switch st {
	case store.GameZombie:
		c.Zombie++
	case store.GameImmune:
		c.Immune++
	default:
		c.Human++
	}
}

// peopleStates maps each of the user's active, playing connections to their
// side this week. Only people you have met can see which side you are on.
func peopleStates(tx store.Tx, userID, week string) map[string]store.GameState {
	out := map[string]store.GameState{}
	var ids []string
	for _, id := range activeOthers(tx, userID) {
		if u, ok := tx.User(id); ok && !u.GameOptOut {
			ids = append(ids, id)
			out[id] = store.GameHuman
		}
	}
	for _, p := range tx.GamePlayers(week, ids) {
		out[p.UserID] = p.State
	}
	return out
}

func (s *Server) handleGame(w http.ResponseWriter, _ *http.Request, userID string) {
	now := s.cfg.Now()
	week := isoWeek(now)
	var resp map[string]any
	if err := s.st.Tx(func(tx store.Tx) error {
		u, _ := tx.User(userID)
		me := loadPlayer(tx, userID, week)
		var people gameCounts
		for _, st := range peopleStates(tx, userID, week) {
			people.add(st)
		}
		allies := len(me.Allies)
		if me.State == store.GameImmune {
			allies = s.cfg.GameAllies
		}
		resp = map[string]any{
			"week":    week,
			"ends_at": weekEnd(now),
			"playing": !u.GameOptOut,
			"me": map[string]any{
				"state": me.State, "patient_zero": me.PatientZero, "bites": me.Bites, "cures": me.Cures,
				"allies": allies, "allies_needed": s.cfg.GameAllies,
			},
			"people": people,
		}
		if me.LastTapID != "" {
			last := map[string]string{"tap_id": me.LastTapID, "event": me.LastEvent}
			if o, ok := tx.User(me.LastOther); ok {
				last["other"] = o.DisplayName
			}
			resp["last"] = last
		}
		if me.State == store.GameZombie && me.TurnedBy != "" {
			if o, ok := tx.User(me.TurnedBy); ok {
				resp["turned_by"] = o.DisplayName
			}
		}
		return nil
	}); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, resp)
}

func (s *Server) handleGameSettings(w http.ResponseWriter, r *http.Request, userID string) {
	var req struct {
		Playing bool `json:"playing"`
	}
	if err := decode(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	if err := s.st.Tx(func(tx store.Tx) error {
		u, ok := tx.User(userID)
		if !ok {
			return fail(404, "not_found", "no such user")
		}
		u.GameOptOut = !req.Playing
		tx.PutUser(u)
		return nil
	}); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"playing": req.Playing})
}
