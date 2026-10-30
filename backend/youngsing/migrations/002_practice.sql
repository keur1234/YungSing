-- Practice mode: one row per finished (or stopped) practice run
CREATE TABLE practice_sessions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id     TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    singer      TEXT NOT NULL DEFAULT '',
    score       REAL NOT NULL,             -- 0..100, time-weighted pitch accuracy
    notes_hit   INTEGER NOT NULL DEFAULT 0,
    notes_total INTEGER NOT NULL DEFAULT 0,
    mean_cents  REAL,                      -- average signed deviation (+ = sharp)
    key_shift   INTEGER NOT NULL DEFAULT 0,
    tempo       REAL NOT NULL DEFAULT 1,
    sung_seconds REAL NOT NULL DEFAULT 0,
    details     TEXT NOT NULL DEFAULT '{}',
    created_at  TEXT NOT NULL
);
CREATE INDEX ix_practice_song ON practice_sessions(song_id, score);
