CREATE TABLE IF NOT EXISTS notebooks (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  opened INTEGER NOT NULL,
  used INTEGER NOT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS opened ON notebooks (opened);
CREATE INDEX IF NOT EXISTS used ON notebooks (used);
