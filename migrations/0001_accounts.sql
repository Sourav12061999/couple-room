CREATE TABLE users (
    id TEXT PRIMARY KEY NOT NULL,
    email TEXT NOT NULL UNIQUE
);

CREATE TABLE login_challenges (
    email TEXT PRIMARY KEY NOT NULL,
    nonce TEXT NOT NULL,
    code_digest TEXT,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL CHECK (attempts >= 0),
    last_sent_at INTEGER NOT NULL,
    window_start INTEGER NOT NULL,
    send_count INTEGER NOT NULL CHECK (send_count > 0),
    redeemed_session_id TEXT
);

CREATE TABLE sessions (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_digest TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL
);

CREATE INDEX sessions_by_user ON sessions (user_id, expires_at);

CREATE TABLE pairs (
    id TEXT PRIMARY KEY NOT NULL
);

CREATE TABLE pair_memberships (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES users (id),
    pair_id TEXT NOT NULL REFERENCES pairs (id) ON DELETE CASCADE
);

CREATE INDEX members_by_pair ON pair_memberships (pair_id);

CREATE TABLE partner_invitations (
    id TEXT PRIMARY KEY NOT NULL,
    sender_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    recipient_email TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    UNIQUE (sender_id, recipient_email)
);

CREATE INDEX invitations_by_recipient ON partner_invitations (recipient_email, expires_at);

CREATE TRIGGER clean_up_deleted_account BEFORE DELETE ON users
BEGIN
    DELETE FROM pairs WHERE id = (SELECT pair_id FROM pair_memberships WHERE user_id = OLD.id);
    DELETE FROM partner_invitations WHERE recipient_email = OLD.email;
    DELETE FROM login_challenges WHERE email = OLD.email;
END;
