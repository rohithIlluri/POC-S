-- Limits per network. net is a keyed fingerprint of an IP address, never the
-- address; the key is not in the database. It lives and dies with its row.
ALTER TABLE presence ADD COLUMN net text NOT NULL DEFAULT '';
CREATE INDEX presence_net ON presence (net, updated_at);
ALTER TABLE reports ADD COLUMN net text NOT NULL DEFAULT '';

-- How much of a limit a phone or network has used. key is a fingerprint too.
-- A row is deleted once its window (an hour at most) is over.
CREATE TABLE rates (
    key  text PRIMARY KEY,
    n    bigint NOT NULL,
    ends timestamptz NOT NULL
);
CREATE INDEX rates_ends ON rates (ends);
