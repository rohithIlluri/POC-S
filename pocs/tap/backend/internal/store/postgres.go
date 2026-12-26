package store

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"math/rand/v2"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var migrations embed.FS

// Postgres is the Store that several instances share. Every transaction runs
// SERIALIZABLE and is retried when two conflict, so two polls can never both
// deliver the same message.
type Postgres struct {
	pool       *pgxpool.Pool
	maxRetries int
}

// OpenPostgres connects and applies any pending migrations.
func OpenPostgres(ctx context.Context, url string) (*Postgres, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	// Many small serverless instances share one database, so each keeps few
	// connections, lets idle ones go, and never lets one query hang a request.
	cfg.MaxConns = 4
	cfg.MaxConnIdleTime = 30 * time.Second
	cfg.HealthCheckPeriod = 15 * time.Second
	cfg.ConnConfig.ConnectTimeout = 5 * time.Second
	if cfg.ConnConfig.RuntimeParams == nil {
		cfg.ConnConfig.RuntimeParams = map[string]string{}
	}
	cfg.ConnConfig.RuntimeParams["statement_timeout"] = "5000"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	p := &Postgres{pool: pool, maxRetries: 20}
	if err := p.migrate(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return p, nil
}

func (p *Postgres) Close() { p.pool.Close() }

func (p *Postgres) migrate(ctx context.Context) error {
	// Several instances can start at once (a serverless deploy does). One
	// session-level advisory lock makes them take turns, and each re-checks
	// what is already applied once it holds the lock.
	conn, err := p.pool.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()
	const lockID = 7461_0001
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, lockID); err != nil {
		return err
	}
	defer func() { _, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, lockID) }()

	if _, err := conn.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		return err
	}
	names, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		return err
	}
	sort.Strings(names)
	for _, name := range names {
		var done bool
		if err := conn.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $1)`, name).Scan(&done); err != nil {
			return err
		}
		if done {
			continue
		}
		sql, err := migrations.ReadFile(name)
		if err != nil {
			return err
		}
		err = pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, string(sql)); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			_, err := tx.Exec(ctx, `INSERT INTO schema_migrations (version) VALUES ($1)`, name)
			return err
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// DBError marks a database failure, as opposed to an error fn returned.
type DBError struct{ Err error }

func (e *DBError) Error() string { return "database: " + e.Err.Error() }
func (e *DBError) Unwrap() error { return e.Err }

func (p *Postgres) Tx(fn func(Tx) error) error {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	for attempt := 0; ; attempt++ {
		err := p.once(ctx, fn)
		if !retryable(err) || attempt >= p.maxRetries {
			return err
		}
		time.Sleep(time.Duration(1+rand.IntN(5*(attempt+1))) * time.Millisecond)
	}
}

func (p *Postgres) once(ctx context.Context, fn func(Tx) error) error {
	tx, err := p.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.Serializable})
	if err != nil {
		return &DBError{err}
	}
	t := &pgTx{ctx: ctx, tx: tx}
	ferr := fn(t)
	if t.err != nil {
		_ = tx.Rollback(ctx)
		return &DBError{t.err}
	}
	if ferr != nil {
		_ = tx.Rollback(ctx)
		return ferr
	}
	if err := tx.Commit(ctx); err != nil {
		return &DBError{err}
	}
	return nil
}

func retryable(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && (pg.Code == "40001" || pg.Code == "40P01")
}

// pgTx implements Tx. The interface has no error returns (the in-memory
// store can't fail), so the first database error is kept in err, later
// calls become no-ops, and Postgres.Tx rolls back and reports it.
type pgTx struct {
	ctx context.Context
	tx  pgx.Tx
	err error
}

func (t *pgTx) exec(sql string, args ...any) {
	if t.err != nil {
		return
	}
	_, t.err = t.tx.Exec(t.ctx, sql, args...)
}

func (t *pgTx) many(scan func(pgx.Rows) error, sql string, args ...any) {
	if t.err != nil {
		return
	}
	rows, err := t.tx.Query(t.ctx, sql, args...)
	if err != nil {
		t.err = err
		return
	}
	defer rows.Close()
	for rows.Next() {
		if err := scan(rows); err != nil {
			t.err = err
			return
		}
	}
	t.err = rows.Err()
}

func (t *pgTx) count(sql string, args ...any) int {
	if t.err != nil {
		return 0
	}
	var n int
	t.err = t.tx.QueryRow(t.ctx, sql, args...).Scan(&n)
	return n
}

func (t *pgTx) PutPresence(p Presence) {
	t.exec(`INSERT INTO presence (device, sign_key, box_key, bind, name, geohash, lat, lon, updated_at, net)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (device) DO UPDATE SET sign_key = $2, box_key = $3, bind = $4, name = $5, geohash = $6, lat = $7, lon = $8, updated_at = $9, net = $10`,
		p.Device, p.SignKey, p.BoxKey, p.Bind, p.Name, p.Geohash, p.Lat, p.Lon, p.UpdatedAt, p.Net)
}

func (t *pgTx) PresenceOf(device string) (Presence, bool) {
	p, found := Presence{Device: device}, false
	t.many(func(rows pgx.Rows) error {
		found = true
		return rows.Scan(&p.Geohash, &p.UpdatedAt)
	}, `SELECT geohash, updated_at FROM presence WHERE device = $1`, device)
	return p, found
}

func (t *pgTx) DeletePresence(device string) {
	t.exec(`DELETE FROM presence WHERE device = $1`, device)
}

func (t *pgTx) PresenceNear(minLat, maxLat, minLon, maxLon float64, since time.Time) []Presence {
	var out []Presence
	t.many(func(rows pgx.Rows) error {
		var p Presence
		if err := rows.Scan(&p.Device, &p.SignKey, &p.BoxKey, &p.Bind, &p.Name, &p.Geohash, &p.Lat, &p.Lon, &p.UpdatedAt, &p.Net); err != nil {
			return err
		}
		out = append(out, p)
		return nil
	}, `SELECT device, sign_key, box_key, bind, name, geohash, lat, lon, updated_at, net FROM presence
		WHERE updated_at >= $1 AND lat BETWEEN $2 AND $3 AND lon BETWEEN $4 AND $5 ORDER BY device`,
		since, minLat, maxLat, minLon, maxLon)
	return out
}

func (p *Postgres) CountNear(minLat, maxLat, minLon, maxLon float64, since time.Time) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	var n int
	err := p.pool.QueryRow(ctx, `SELECT count(*) FROM presence WHERE updated_at >= $1 AND lat BETWEEN $2 AND $3 AND lon BETWEEN $4 AND $5`,
		since, minLat, maxLat, minLon, maxLon).Scan(&n)
	return n, err
}

func (p *Postgres) CountNet(net, notDevice string, since time.Time) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	var n int
	err := p.pool.QueryRow(ctx, `SELECT count(*) FROM presence WHERE net = $1 AND updated_at >= $2 AND device <> $3`, net, since, notDevice).Scan(&n)
	return n, err
}

func (p *Postgres) Take(key string, n int, window time.Duration, now time.Time) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	var used int
	err := p.pool.QueryRow(ctx, `INSERT INTO rates (key, n, ends) VALUES ($1, $2, $3)
		ON CONFLICT (key) DO UPDATE SET
			n = CASE WHEN rates.ends <= $4 THEN $2 ELSE rates.n + $2 END,
			ends = CASE WHEN rates.ends <= $4 THEN $3 ELSE rates.ends END
		RETURNING n`, key, n, now.Add(window), now).Scan(&used)
	return used, err
}

func (t *pgTx) PutMail(m Mail) {
	t.exec(`INSERT INTO mail (to_device, from_device, from_key, payload, created_at) VALUES ($1, $2, $3, $4, $5)`,
		m.To, m.From, m.FromKey, m.Payload, m.CreatedAt)
}

func (t *pgTx) TakeMail(to string, maxBytes int) []Mail {
	var out []Mail
	var ids []int64
	t.many(func(rows pgx.Rows) error {
		m := Mail{To: to}
		if err := rows.Scan(&m.ID, &m.From, &m.FromKey, &m.Payload, &m.CreatedAt); err != nil {
			return err
		}
		out = append(out, m)
		ids = append(ids, m.ID)
		return nil
	}, `SELECT id, from_device, from_key, payload, created_at FROM mail
		WHERE id IN (SELECT id FROM (
			SELECT id, sum(octet_length(payload)) OVER (ORDER BY id) AS upto FROM mail WHERE to_device = $1 AND payload <> ''
		) AS waiting WHERE upto <= $2)
		AND payload <> '' ORDER BY id FOR UPDATE`, to, maxBytes)
	if len(ids) > 0 {
		t.exec(`UPDATE mail SET payload = '' WHERE id = ANY ($1)`, ids)
	}
	return out
}

func (t *pgTx) SentSince(from string, since time.Time) int {
	return t.count(`SELECT count(*) FROM mail WHERE from_device = $1 AND created_at >= $2`, from, since)
}

func (t *pgTx) PutReport(reporter, about, net string, at time.Time) {
	t.exec(`INSERT INTO reports (reporter, about, at, net) VALUES ($1, $2, $3, $4)
		ON CONFLICT (reporter, about) DO UPDATE SET at = $3, net = $4`, reporter, about, at, net)
}

func (t *pgTx) Reporters(about []string, since time.Time, perNet int) map[string]int {
	out := map[string]int{}
	t.many(func(rows pgx.Rows) error {
		var device string
		var n int
		err := rows.Scan(&device, &n)
		out[device] = n
		return err
	}, `SELECT about, sum(CASE WHEN net = '' OR $3 <= 0 THEN n ELSE least(n, $3) END)::int
		FROM (SELECT about, net, count(*) AS n FROM reports WHERE about = ANY ($1) AND at >= $2 GROUP BY about, net) AS by_net
		GROUP BY about`, about, since, perNet)
	return out
}

func (t *pgTx) Forget(presenceBefore, mailBefore, reportsBefore, now time.Time) {
	t.exec(`DELETE FROM rates WHERE ends <= $1`, now)
	t.exec(`DELETE FROM presence WHERE updated_at < $1`, presenceBefore)
	t.exec(`DELETE FROM mail WHERE created_at < $1`, mailBefore)
	t.exec(`DELETE FROM reports WHERE at < $1`, reportsBefore)
}
