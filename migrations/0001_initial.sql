CREATE TABLE admin_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX admin_sessions_expiry ON admin_sessions(expires_at);

CREATE TABLE login_attempts (
  client TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);

CREATE TABLE theatres (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  area TEXT NOT NULL,
  cineplex_id TEXT UNIQUE,
  url TEXT
);
INSERT INTO theatres (id,name,area) VALUES
  ('scotiabank-toronto','Scotiabank Theatre Toronto','Entertainment District'),
  ('yonge-dundas','Cineplex Cinemas Yonge-Dundas and VIP','Downtown'),
  ('varsity','Cineplex Odeon Varsity and VIP Cinemas','Yorkville'),
  ('yonge-eglinton','Cineplex Cinemas Yonge-Eglinton and VIP','Midtown'),
  ('yorkdale','Cineplex Cinemas Yorkdale','North York'),
  ('queensway','Cineplex Cinemas Queensway and VIP','Etobicoke'),
  ('beaches','Cineplex Cinemas Beaches','The Beaches');

CREATE TABLE movies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,
  discovered_at INTEGER NOT NULL
);
CREATE INDEX movies_freshness ON movies(discovered_at);
CREATE INDEX movies_name ON movies(name COLLATE NOCASE);

CREATE TABLE trackers (
  id TEXT PRIMARY KEY,
  movie TEXT NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  time_from TEXT NOT NULL,
  time_to TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 12),
  formats TEXT NOT NULL,
  preferences TEXT NOT NULL,
  topic_cipher TEXT NOT NULL DEFAULT '',
  expires TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','paused','expired','successful')),
  health TEXT,
  last_check TEXT,
  matches TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX trackers_status_expiry ON trackers(status, expires, date_to);
CREATE INDEX trackers_check_order ON trackers(last_check);

CREATE TABLE tracker_theatres (
  tracker_id TEXT NOT NULL REFERENCES trackers(id) ON DELETE CASCADE,
  theatre_id TEXT NOT NULL REFERENCES theatres(id),
  PRIMARY KEY(tracker_id,theatre_id)
);
CREATE INDEX tracker_theatres_theatre ON tracker_theatres(theatre_id);

CREATE TABLE screenings (
  id TEXT PRIMARY KEY,
  movie TEXT NOT NULL,
  theatre_id TEXT NOT NULL REFERENCES theatres(id),
  starts_at TEXT NOT NULL,
  formats TEXT NOT NULL,
  booking_url TEXT NOT NULL
);
CREATE INDEX screenings_start ON screenings(starts_at);

CREATE TABLE seat_snapshots (
  screening_id TEXT NOT NULL REFERENCES screenings(id) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  seat_count INTEGER,
  PRIMARY KEY(screening_id,checked_at)
);
CREATE INDEX seat_snapshots_age ON seat_snapshots(checked_at);

CREATE TABLE notification_state (
  tracker_id TEXT NOT NULL REFERENCES trackers(id) ON DELETE CASCADE,
  screening_id TEXT NOT NULL REFERENCES screenings(id) ON DELETE CASCADE,
  screening_key TEXT NOT NULL,
  available INTEGER NOT NULL,
  sent_score INTEGER,
  pending INTEGER NOT NULL,
  last_attempt INTEGER,
  PRIMARY KEY(tracker_id,screening_key)
);
CREATE INDEX notification_state_screening ON notification_state(screening_id);
CREATE TABLE notification_events (
  id TEXT PRIMARY KEY,
  tracker_id TEXT NOT NULL REFERENCES trackers(id) ON DELETE CASCADE,
  screening_id TEXT NOT NULL REFERENCES screenings(id) ON DELETE CASCADE,
  screening_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  topic_key TEXT NOT NULL,
  score INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('attempting','sent','failed'))
);
CREATE INDEX notification_events_screening ON notification_events(screening_id);
CREATE INDEX notification_events_tracker ON notification_events(tracker_id);
CREATE INDEX notification_events_age ON notification_events(created_at);
CREATE INDEX notification_events_recent ON notification_events(screening_key,topic_key,created_at DESC);

CREATE TABLE check_runs (
  id TEXT PRIMARY KEY,
  tracker_id TEXT NOT NULL REFERENCES trackers(id) ON DELETE CASCADE,
  checked_at TEXT NOT NULL,
  health TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX check_runs_history ON check_runs(tracker_id,checked_at DESC);
CREATE INDEX check_runs_age ON check_runs(checked_at);

CREATE TABLE browserless_limits (
  resource TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  PRIMARY KEY(resource,attempted_at)
);
CREATE INDEX browserless_limits_age ON browserless_limits(attempted_at);
CREATE TABLE scheduler_lock (
  name TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  until_ms INTEGER NOT NULL
);

CREATE TABLE showtime_cache (
  resource TEXT PRIMARY KEY,
  discovered_at INTEGER NOT NULL,
  screenings TEXT NOT NULL
);
CREATE INDEX showtime_cache_age ON showtime_cache(discovered_at);
