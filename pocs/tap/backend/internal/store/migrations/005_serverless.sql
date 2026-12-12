-- Sign-in is a name and the phone's device key: Tap keeps no phone numbers.
ALTER TABLE users DROP COLUMN phone_hash;

-- State every instance must share once tapd runs on more than one
-- (serverless hosting): QR tap relays and server secrets.

-- The scanning phone's half of a QR tap, for the phone that showed the code.
CREATE TABLE tap_relays (
    to_nonce   text PRIMARY KEY,
    from_user  text NOT NULL REFERENCES users ON DELETE CASCADE,
    nonce      text NOT NULL,
    eph_pub    text NOT NULL,
    geohash    text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL
);
CREATE INDEX tap_relays_created ON tap_relays (created_at);

-- The receipt key, created once on first start when it is not provided in
-- the environment.
CREATE TABLE server_secrets (
    name  text PRIMARY KEY,
    value text NOT NULL
);
