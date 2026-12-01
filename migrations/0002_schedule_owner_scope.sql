ALTER TABLE schedule_jobs ADD COLUMN owner_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_schedule_jobs_owner_due ON schedule_jobs(owner_id, status, scheduled_at);
