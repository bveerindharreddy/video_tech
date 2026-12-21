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

-- Recording settings live on the event so they are fixed before the first
-- frame arrives. Recording is on unless the host opts out (vision section 7).
ALTER TABLE events
  ADD COLUMN IF NOT EXISTS recording_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE events
  ADD COLUMN IF NOT EXISTS retention_days INTEGER NOT NULL DEFAULT 7;

CREATE INDEX IF NOT EXISTS events_state_idx ON events (state);
CREATE INDEX IF NOT EXISTS events_publisher_idx ON events (publisher_id);
CREATE INDEX IF NOT EXISTS events_scheduled_idx ON events (scheduled_for);

-- One camera feed into an event: a phone, a DSLR through an encoder, a GoPro,
-- an ATEM Mini. Each carries its own ingest name and stream key so a single
-- event can receive several simultaneous feeds, an operator can name them
-- (Stage, Bride, Groom, Entrance), and revoking one camera never disturbs the
-- others.
--
-- Every event has exactly one primary source whose ingest_name IS the event id
-- and whose stream_key is the event's own -- that is the feed the Event ID has
-- always carried, and it remains what guests play back. Additional sources are
-- ingested and monitored alongside it; selecting which one reaches the audience
-- is Phase 4 (multi-camera production).
CREATE TABLE IF NOT EXISTS event_sources (
  id           BIGSERIAL PRIMARY KEY,
  event_id     TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  ingest_name  TEXT NOT NULL UNIQUE,
  stream_key   TEXT NOT NULL UNIQUE,
  is_primary   BOOLEAN NOT NULL DEFAULT FALSE,
  removed      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_live_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS event_sources_event_idx ON event_sources (event_id);
-- One primary per event, enforced rather than assumed.
CREATE UNIQUE INDEX IF NOT EXISTS event_sources_primary_idx
  ON event_sources (event_id) WHERE is_primary;

-- The operator's selected audience feed. Null means choose the primary
-- source when live, otherwise the first available live feed.
ALTER TABLE events
  ADD COLUMN IF NOT EXISTS program_source_id BIGINT REFERENCES event_sources(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS program_cuts (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  source_id BIGINT NOT NULL REFERENCES event_sources(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  selected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS program_cuts_event_idx ON program_cuts(event_id, selected_at);

-- Backfills a primary source for any event created before multi-camera ingest
-- existed, so their encoders keep publishing to the same endpoint. Idempotent:
-- schema.sql is re-applied on every boot.
INSERT INTO event_sources (event_id, label, ingest_name, stream_key, is_primary)
  SELECT e.event_id, 'Main', e.event_id, e.stream_key, TRUE
    FROM events e
   WHERE NOT EXISTS (
     SELECT 1 FROM event_sources s WHERE s.event_id = e.event_id AND s.is_primary
   );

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

-- Which camera this connection came from. Nullable so sessions recorded
-- before multi-camera ingest keep their history.
ALTER TABLE stream_sessions
  ADD COLUMN IF NOT EXISTS source_id BIGINT REFERENCES event_sources(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS stream_sessions_event_idx ON stream_sessions (event_id);
CREATE INDEX IF NOT EXISTS stream_sessions_open_idx ON stream_sessions (event_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS stream_sessions_source_idx ON stream_sessions (source_id);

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

-- Human host accounts; existing API-key publishers remain compatible.
ALTER TABLE publishers ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE publishers ADD COLUMN IF NOT EXISTS password_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS publishers_email_idx ON publishers (email) WHERE email IS NOT NULL;

-- One invitation belongs to one camera. A one-time claim yields a scoped
-- device session; it never grants event management or other cameras' keys.
CREATE TABLE IF NOT EXISTS event_devices (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
  source_id BIGINT NOT NULL UNIQUE REFERENCES event_sources(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  invite_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours',
  claimed_at TIMESTAMPTZ,
  session_id TEXT,
  device_name TEXT,
  last_seen_at TIMESTAMPTZ,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS event_devices_event_idx ON event_devices(event_id);

CREATE TABLE IF NOT EXISTS administrators (
 id BIGSERIAL PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 password_hash TEXT NOT NULL, disabled BOOLEAN NOT NULL DEFAULT FALSE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE publishers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- Password reset and email verification. Accounts that existed before this
-- column, and accounts an administrator creates, count as verified.
ALTER TABLE publishers ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
-- Host JWTs issued before this moment are rejected (set on password reset).
ALTER TABLE publishers ADD COLUMN IF NOT EXISTS sessions_valid_after TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS account_tokens (
  id BIGSERIAL PRIMARY KEY,
  publisher_id BIGINT NOT NULL REFERENCES publishers(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('reset', 'verify')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS account_tokens_publisher_idx ON account_tokens (publisher_id, purpose);

-- Guests can watch the recording after the event only if the host shares it.
ALTER TABLE events ADD COLUMN IF NOT EXISTS replay_public BOOLEAN NOT NULL DEFAULT FALSE;
