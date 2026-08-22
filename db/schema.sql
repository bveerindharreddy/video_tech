-- Vivent live streaming control plane schema.
-- Applied idempotently on API boot; safe to re-run.

CREATE TABLE IF NOT EXISTS publishers (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  api_key_hash  TEXT NOT NULL UNIQUE,
  banned        BOOLEAN NOT NULL DEFAULT FALSE,
  banned_reason TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per celebration. event_id is the forever-unique identifier shared
-- with guests; it is generated at invitation time, long before the stream runs.
CREATE TABLE IF NOT EXISTS events (
  id             BIGSERIAL PRIMARY KEY,
  event_id       TEXT NOT NULL UNIQUE,
  event_uuid     UUID NOT NULL UNIQUE,
  publisher_id   BIGINT NOT NULL REFERENCES publishers(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  host_name      TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  scheduled_for  TIMESTAMPTZ,
  stream_key     TEXT NOT NULL UNIQUE,
  state          TEXT NOT NULL DEFAULT 'scheduled',
  terminated     BOOLEAN NOT NULL DEFAULT FALSE,
  terminated_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at     TIMESTAMPTZ,
  ended_at       TIMESTAMPTZ,
  CONSTRAINT events_state_check
    CHECK (state IN ('scheduled', 'starting', 'live', 'ended'))
);

CREATE INDEX IF NOT EXISTS events_state_idx ON events (state);
CREATE INDEX IF NOT EXISTS events_publisher_idx ON events (publisher_id);
CREATE INDEX IF NOT EXISTS events_scheduled_idx ON events (scheduled_for);

-- One row per ingest connection. A single event may be republished after a
-- dropout, so an event can own several sessions.
CREATE TABLE IF NOT EXISTS stream_sessions (
  id            BIGSERIAL PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  protocol      TEXT NOT NULL,
  client_ip     TEXT,
  srs_client_id TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at      TIMESTAMPTZ,
  peak_viewers  INTEGER NOT NULL DEFAULT 0,
  total_joins   INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS stream_sessions_event_idx ON stream_sessions (event_id);
CREATE INDEX IF NOT EXISTS stream_sessions_open_idx ON stream_sessions (event_id) WHERE ended_at IS NULL;

-- Raw viewer telemetry. Drop-off reporting is derived from these rows.
CREATE TABLE IF NOT EXISTS viewer_events (
  id         BIGSERIAL PRIMARY KEY,
  event_id   TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  session_id BIGINT REFERENCES stream_sessions(id) ON DELETE SET NULL,
  viewer_id  TEXT NOT NULL,
  action     TEXT NOT NULL,
  client_ip  TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT viewer_events_action_check CHECK (action IN ('join', 'leave'))
);

CREATE INDEX IF NOT EXISTS viewer_events_event_idx ON viewer_events (event_id, occurred_at);

-- Append-only operator audit trail for terminate/ban actions.
CREATE TABLE IF NOT EXISTS admin_actions (
  id         BIGSERIAL PRIMARY KEY,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  target     TEXT NOT NULL,
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
