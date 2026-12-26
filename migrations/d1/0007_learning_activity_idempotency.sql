-- 0007: store a payload fingerprint for idempotency keys so the same key
-- cannot silently represent two different requests.
ALTER TABLE learning_activity_events ADD COLUMN request_hash TEXT;
