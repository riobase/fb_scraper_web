CREATE TABLE IF NOT EXISTS schedule_jobs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  network TEXT NOT NULL,
  target_url TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'publishing', 'published', 'failed', 'due_unpublished', 'cancelled')),
  created_at TEXT NOT NULL,
  due_at TEXT,
  last_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at TEXT,
  published_at TEXT,
  platform_message_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_schedule_jobs_due ON schedule_jobs(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_schedule_jobs_lease ON schedule_jobs(status, claimed_at);
CREATE TABLE IF NOT EXISTS schedule_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  event TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY(job_id) REFERENCES schedule_jobs(id)
);
CREATE INDEX IF NOT EXISTS idx_schedule_events_job ON schedule_events(job_id, created_at);
