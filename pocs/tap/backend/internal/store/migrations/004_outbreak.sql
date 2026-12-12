-- Outbreak: the weekly zombie tag game played through taps.

ALTER TABLE users ADD COLUMN game_opt_out boolean NOT NULL DEFAULT false;

CREATE TABLE game_players (
    user_id      text NOT NULL REFERENCES users ON DELETE CASCADE,
    week         text NOT NULL,
    state        text NOT NULL, -- human | zombie | immune
    patient_zero boolean NOT NULL DEFAULT false,
    turned_by    text NOT NULL DEFAULT '',
    bites        integer NOT NULL DEFAULT 0,
    cures        integer NOT NULL DEFAULT 0,
    allies       text[] NOT NULL DEFAULT '{}',
    last_tap_id  text NOT NULL DEFAULT '',
    last_event   text NOT NULL DEFAULT '',
    last_other   text NOT NULL DEFAULT '',
    updated_at   timestamptz NOT NULL,
    PRIMARY KEY (user_id, week)
);
CREATE INDEX game_players_week ON game_players (week, user_id);

-- One row per (week, ~5 km cell) once that cell has a zombie. Holds no user id.
CREATE TABLE outbreaks (
    week       text NOT NULL,
    cell       text NOT NULL,
    started_at timestamptz NOT NULL,
    PRIMARY KEY (week, cell)
);
