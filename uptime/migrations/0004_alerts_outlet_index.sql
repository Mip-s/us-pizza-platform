-- /api/status looks up each outlet's latest alert and new alerts since the last poll. Without this index both
-- queries read the whole alerts table on every dashboard refresh, which used up D1's free 5M rows-read/day on
-- 7/12/2026 (monitoring stopped 6:29 PM until the 8 AM reset).
CREATE INDEX IF NOT EXISTS idx_alerts_outlet_id ON alerts (outlet_id, id);
