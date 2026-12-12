-- State that must be shared by every instance once tapd runs on more than
-- one (serverless hosting): sign-in codes, QR tap relays, server secrets.

-- Keyed by the salted phone hash; holds a hash of the code, never the code.
CREATE TABLE otps (
    phone_hash   text PRIMARY KEY,
    code_hash    text NOT NULL,
    expires      timestamptz NOT NULL,
    attempts     integer NOT NULL,
    window_start timestamptz NOT NULL,
    starts       integer NOT NULL,
    last_start   timestamptz NOT NULL
);

-- The scanning phone's half of a QR tap, for the phone that showed the code.
CREATE TABLE tap_relays (
    to_nonce   text PRIMARY KEY,
    from_user  text NOT NULL REFERENCES users ON DELETE CASCADE,
    nonce      text NOT NULL,
    eph_pub    text NOT NULL,
    created_at timestamptz NOT NULL
);
CREATE INDEX tap_relays_created ON tap_relays (created_at);

-- Phone salt and receipt key, created once on first start when they are
-- not provided in the environment.
CREATE TABLE server_secrets (
    name  text PRIMARY KEY,
    value text NOT NULL
);
