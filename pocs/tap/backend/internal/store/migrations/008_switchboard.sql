-- Tap keeps nothing about its users. Everything a person has (their key,
-- name, people, chats, game) lives on their own phone. The server is a
-- switchboard: it remembers only short-lived, anonymous rows.
--
-- Drop everything the earlier, account-based server kept.
DROP TABLE IF EXISTS chat_messages, chats, radar_pings, radar_presence, tap_relays, server_secrets,
    outbreaks, game_players, tap_attempts, props_votes, props_rounds, event_members, events,
    reports, blocks, edge_meta, edges, taps, pending_claims, nonces, devices, sessions, users CASCADE;

-- A device with its radar open. lat/lon are a geohash-8 cell centre (about
-- 38 x 19 m). Rows older than 30 seconds are deleted.
CREATE TABLE presence (
    device     text PRIMARY KEY,
    sign_key   text NOT NULL,
    box_key    text NOT NULL,
    bind       text NOT NULL,
    name       text NOT NULL,
    geohash    text NOT NULL,
    lat        double precision NOT NULL,
    lon        double precision NOT NULL,
    updated_at timestamptz NOT NULL
);
CREATE INDEX presence_near ON presence (updated_at, lat, lon);

-- End-to-end encrypted envelopes between devices. The server can't read
-- them; payload is emptied on delivery and rows are deleted within minutes.
CREATE TABLE mail (
    id          bigserial PRIMARY KEY,
    to_device   text NOT NULL,
    from_device text NOT NULL,
    from_key    text NOT NULL,
    payload     text NOT NULL,
    created_at  timestamptz NOT NULL
);
CREATE INDEX mail_to ON mail (to_device) WHERE payload <> '';
CREATE INDEX mail_from ON mail (from_device, created_at);
CREATE INDEX mail_age ON mail (created_at);

-- Anonymous reports between device fingerprints, deleted after 24 hours.
CREATE TABLE reports (
    reporter text NOT NULL,
    about    text NOT NULL,
    at       timestamptz NOT NULL,
    PRIMARY KEY (reporter, about)
);
CREATE INDEX reports_about ON reports (about, at);
