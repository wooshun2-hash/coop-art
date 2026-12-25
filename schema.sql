-- 협동화 도안 제작기 (coop.chubbyedu.com) D1 스키마
CREATE TABLE IF NOT EXISTS designs (
  id TEXT PRIMARY KEY,
  chubby_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  rows INTEGER NOT NULL DEFAULT 4,
  cols INTEGER NOT NULL DEFAULT 5,
  settings_json TEXT NOT NULL,
  source_image TEXT NOT NULL,
  outline_image TEXT NOT NULL,
  thumb_image TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_designs_user_updated
  ON designs(chubby_user_id, updated_at DESC);
