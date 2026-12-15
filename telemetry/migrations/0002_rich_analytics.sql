-- Rich indexed columns on events (nullable for zero-downtime compatibility with archived/older events)
ALTER TABLE events ADD COLUMN provider TEXT;
ALTER TABLE events ADD COLUMN model TEXT;
ALTER TABLE events ADD COLUMN error_code TEXT;
ALTER TABLE events ADD COLUMN school TEXT;
ALTER TABLE events ADD COLUMN action_name TEXT;
ALTER TABLE events ADD COLUMN step_name TEXT;
ALTER TABLE events ADD COLUMN step_status TEXT;
ALTER TABLE events ADD COLUMN integration_kind TEXT;
ALTER TABLE events ADD COLUMN target TEXT;
ALTER TABLE events ADD COLUMN is_fallback INTEGER;
ALTER TABLE events ADD COLUMN duration_ms INTEGER;
ALTER TABLE events ADD COLUMN session_id TEXT;
ALTER TABLE events ADD COLUMN cohort_id TEXT;

CREATE INDEX events_provider_received ON events(archived, provider, received_at DESC);
CREATE INDEX events_error_received ON events(archived, error_code, received_at DESC);
CREATE INDEX events_school_received ON events(archived, school, received_at DESC);
CREATE INDEX events_action_received ON events(archived, action_name, received_at DESC);
CREATE INDEX events_step_received ON events(archived, step_name, received_at DESC);
CREATE INDEX events_integration_received ON events(archived, integration_kind, received_at DESC);
CREATE INDEX events_session_received ON events(archived, session_id, received_at DESC);
CREATE INDEX events_cohort_received ON events(archived, cohort_id, received_at DESC);

-- Cookieless marketing website funnel events (page views, /iu traffic, installer downloads)
CREATE TABLE site_events (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL CHECK(event IN ('page_view', 'download_click', 'cta_click', 'outbound_click')),
  path TEXT NOT NULL,
  platform TEXT,
  target TEXT,
  referrer_host TEXT,
  utm_source TEXT,
  utm_campaign TEXT,
  session_id TEXT,
  received_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX site_events_received ON site_events(received_at DESC, id DESC);
CREATE INDEX site_events_path_received ON site_events(path, received_at DESC);
CREATE INDEX site_events_expiry ON site_events(expires_at);
