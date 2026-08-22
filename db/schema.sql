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

-- The host's invitee roster. Distinct from viewer_events (anonymous watch
-- telemetry) -- this is the named guest list an invitation was actually sent
-- to, tracked by invite_token rather than any guest login.
CREATE TABLE IF NOT EXISTS event_guests (
  id            BIGSERIAL PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  contact       TEXT,
  invite_token  TEXT NOT NULL UNIQUE,
  party_size    INTEGER NOT NULL DEFAULT 1,
  rsvp_status   TEXT NOT NULL DEFAULT 'pending',
  rsvp_note     TEXT,
  invited_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at  TIMESTAMPTZ,
  CONSTRAINT event_guests_rsvp_check CHECK (rsvp_status IN ('pending', 'yes', 'no', 'maybe')),
  CONSTRAINT event_guests_party_size_check CHECK (party_size >= 1)
);

CREATE INDEX IF NOT EXISTS event_guests_event_idx ON event_guests (event_id);

-- One row per person present in an event's chat -- host or guest. Reuses the
-- same viewer_id handle a guest already got from POST /events/:id/join, so
-- chat identity and viewer identity are the same handle rather than a second
-- login the guest has to manage.
CREATE TABLE IF NOT EXISTS chat_participants (
  id           BIGSERIAL PRIMARY KEY,
  event_id     TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  viewer_id    TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT 'guest',
  muted        BOOLEAN NOT NULL DEFAULT FALSE,
  removed      BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chat_participants_role_check CHECK (role IN ('host', 'guest')),
  CONSTRAINT chat_participants_unique UNIQUE (event_id, viewer_id)
);

CREATE INDEX IF NOT EXISTS chat_participants_event_idx ON chat_participants (event_id);

-- The event's one continuous conversation -- open from invitation creation
-- through the livestream and into the configured post-event window.
CREATE TABLE IF NOT EXISTS chat_messages (
  id             BIGSERIAL PRIMARY KEY,
  event_id       TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  participant_id BIGINT NOT NULL REFERENCES chat_participants(id) ON DELETE CASCADE,
  body           TEXT NOT NULL,
  pinned         BOOLEAN NOT NULL DEFAULT FALSE,
  deleted        BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS chat_messages_event_idx ON chat_messages (event_id, created_at);

-- Delegated access to a single event: the cameraman, co-host, photographer or
-- moderator a host authorizes to act on their behalf (vision section 15).
-- Deliberately not a publisher row -- a delegate never owns the event, cannot
-- create events of their own, and loses everything the moment the host
-- revokes the grant. access_token_hash is stored rather than the token itself
-- so a database leak does not hand out working event credentials.
CREATE TABLE IF NOT EXISTS event_access (
  id                BIGSERIAL PRIMARY KEY,
  event_id          TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  role              TEXT NOT NULL,
  label             TEXT NOT NULL,
  access_token_hash TEXT NOT NULL UNIQUE,
  revoked           BOOLEAN NOT NULL DEFAULT FALSE,
  revoked_reason    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at      TIMESTAMPTZ,
  CONSTRAINT event_access_role_check
    CHECK (role IN ('co_host', 'operator', 'photographer', 'moderator'))
);

CREATE INDEX IF NOT EXISTS event_access_event_idx ON event_access (event_id);
