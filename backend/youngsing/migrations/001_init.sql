-- Young Sing schema v1
CREATE TABLE songs (
    id              TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    title_norm      TEXT NOT NULL DEFAULT '',
    artist          TEXT NOT NULL DEFAULT '',
    artist_norm     TEXT NOT NULL DEFAULT '',
    language        TEXT NOT NULL DEFAULT '',
    genre           TEXT NOT NULL DEFAULT '',
    tags            TEXT NOT NULL DEFAULT '[]',
    tags_norm       TEXT NOT NULL DEFAULT '',
    cover_path      TEXT,
    source_type     TEXT NOT NULL,            -- upload | url | youtube
    source_name     TEXT NOT NULL DEFAULT '',
    source_url      TEXT NOT NULL DEFAULT '',
    original_filename TEXT NOT NULL DEFAULT '',
    original_path   TEXT,
    original_sha256 TEXT,
    original_size   INTEGER NOT NULL DEFAULT 0,
    duration        REAL,
    media_info      TEXT NOT NULL DEFAULT '{}',
    has_video       INTEGER NOT NULL DEFAULT 0,
    keep_video      INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'imported', -- imported|processing|ready|published|failed
    stage           TEXT NOT NULL DEFAULT '',          -- last completed pipeline stage
    separation_mode TEXT NOT NULL DEFAULT 'fast',
    lyrics_status   TEXT NOT NULL DEFAULT 'none',      -- none|draft|reviewed|published
    playback_rev    INTEGER NOT NULL DEFAULT 0,        -- bumps whenever playback assets are re-rendered
    trim_start      REAL NOT NULL DEFAULT 0,           -- of the published playback, master timeline
    trim_end        REAL,
    play_count      INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    published_at    TEXT
);
CREATE UNIQUE INDEX ux_songs_sha ON songs(original_sha256) WHERE original_sha256 IS NOT NULL;
CREATE INDEX ix_songs_status ON songs(status);

CREATE TABLE jobs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id         TEXT,
    type            TEXT NOT NULL,
    lane            TEXT NOT NULL DEFAULT 'heavy',     -- heavy (AI) | light (ffmpeg)
    status          TEXT NOT NULL DEFAULT 'queued',    -- queued|running|done|failed|canceled
    progress        REAL,                              -- 0..1 or NULL when indeterminate
    message         TEXT NOT NULL DEFAULT '',
    error           TEXT,
    params          TEXT NOT NULL DEFAULT '{}',
    result          TEXT NOT NULL DEFAULT '{}',
    priority        INTEGER NOT NULL DEFAULT 0,
    attempts        INTEGER NOT NULL DEFAULT 0,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    chain           INTEGER NOT NULL DEFAULT 0,        -- auto-enqueue next pipeline stage on success
    created_at      TEXT NOT NULL,
    started_at      TEXT,
    finished_at     TEXT,
    updated_at      TEXT NOT NULL
);
CREATE INDEX ix_jobs_status ON jobs(status, lane, priority);
CREATE INDEX ix_jobs_song ON jobs(song_id);

CREATE TABLE lyrics (
    song_id     TEXT PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    data        TEXT NOT NULL,          -- JSON, master timeline
    ai_data     TEXT,                   -- last raw AI transcription (kept for alignment)
    status      TEXT NOT NULL DEFAULT 'draft',
    updated_at  TEXT NOT NULL
);

CREATE TABLE edit_projects (
    song_id     TEXT PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    params      TEXT NOT NULL,          -- current non-destructive edit params
    history     TEXT NOT NULL DEFAULT '[]',
    rendered_params TEXT,               -- params of the last successful render
    updated_at  TEXT NOT NULL
);

CREATE TABLE favorites (
    song_id     TEXT PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL
);

CREATE TABLE playlists (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE TABLE playlist_items (
    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    song_id     TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, song_id)
);

CREATE TABLE play_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id     TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    singer      TEXT NOT NULL DEFAULT '',
    started_at  TEXT NOT NULL,
    position    REAL NOT NULL DEFAULT 0,
    completed   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ix_history_song ON play_history(song_id);

CREATE TABLE rooms (
    id          TEXT PRIMARY KEY,
    pin         TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    host_token  TEXT NOT NULL,
    version     INTEGER NOT NULL DEFAULT 0,
    now_playing INTEGER,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL
);
CREATE TABLE queue_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    song_id     TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    singer      TEXT NOT NULL DEFAULT '',
    added_by    TEXT NOT NULL DEFAULT '',
    client_request_id TEXT NOT NULL,
    position    REAL NOT NULL,
    state       TEXT NOT NULL DEFAULT 'queued',  -- queued|playing|done|skipped|removed
    created_at  TEXT NOT NULL,
    UNIQUE(room_id, client_request_id)
);

CREATE TABLE sessions (
    token       TEXT PRIMARY KEY,
    role        TEXT NOT NULL,          -- admin | guest
    room_id     TEXT,
    name        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);

CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
