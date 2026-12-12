-- Radar pings now open a chat rather than connecting straight away.
ALTER TABLE radar_pings RENAME COLUMN tap_id TO chat_id;

-- A text chat between two people. Strangers' chats vanish when either
-- leaves or after a while without messages; once both press Connect the
-- chat is kept.
CREATE TABLE chats (
    id         text PRIMARY KEY,
    user_a     text NOT NULL REFERENCES users ON DELETE CASCADE,
    user_b     text NOT NULL REFERENCES users ON DELETE CASCADE,
    device_a   text NOT NULL,
    device_b   text NOT NULL,
    geohash    text NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    connect_a  boolean NOT NULL DEFAULT false,
    connect_b  boolean NOT NULL DEFAULT false,
    kept       boolean NOT NULL DEFAULT false,
    closed_by  text NOT NULL DEFAULT '',
    last_seq   integer NOT NULL DEFAULT 0
);
CREATE INDEX chats_a ON chats (user_a, updated_at);
CREATE INDEX chats_b ON chats (user_b, updated_at);
CREATE INDEX chats_prune ON chats (updated_at) WHERE NOT kept;

CREATE TABLE chat_messages (
    chat_id   text NOT NULL REFERENCES chats ON DELETE CASCADE,
    seq       integer NOT NULL,
    from_user text NOT NULL,
    text      text NOT NULL,
    at        timestamptz NOT NULL,
    PRIMARY KEY (chat_id, seq)
);
