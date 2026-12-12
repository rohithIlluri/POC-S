-- The radar: who has it open right now, roughly where, and who tapped whom.

-- Presence is the centre of a geohash-8 cell (about 38 x 19 m), refreshed
-- every few seconds while the radar is open and gone soon after it closes.
CREATE TABLE radar_presence (
    user_id    text PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    device_id  text NOT NULL,
    geohash    text NOT NULL,
    lat        double precision NOT NULL,
    lon        double precision NOT NULL,
    updated_at timestamptz NOT NULL
);
CREATE INDEX radar_presence_near ON radar_presence (updated_at, lat, lon);

-- A ping is one person tapping another. Two pings, one each way, make a
-- connection; tap_id is filled in on both once they have.
CREATE TABLE radar_pings (
    from_user  text NOT NULL REFERENCES users ON DELETE CASCADE,
    to_user    text NOT NULL REFERENCES users ON DELETE CASCADE,
    device_id  text NOT NULL,
    created_at timestamptz NOT NULL,
    tap_id     text NOT NULL DEFAULT '',
    PRIMARY KEY (from_user, to_user)
);
CREATE INDEX radar_pings_to ON radar_pings (to_user, created_at);
