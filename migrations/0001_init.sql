-- One row per repository the dashboard reads, with how its last read went.
CREATE TABLE repo (
  name TEXT PRIMARY KEY,
  last_ok TEXT,
  last_try TEXT,
  last_error TEXT,
  read_until TEXT
) STRICT;

CREATE TABLE pr (
  repo TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT,
  author TEXT,
  state TEXT NOT NULL,
  draft INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  merged_at TEXT,
  closed_at TEXT,
  updated_at TEXT NOT NULL,
  additions INTEGER,
  deletions INTEGER,
  undecoded INTEGER NOT NULL DEFAULT 0,
  threads TEXT,
  PRIMARY KEY (repo, number)
) STRICT, WITHOUT ROWID;

-- The review id is GitHub's own, so reading a review again replaces its row.
CREATE TABLE round (
  review_id INTEGER PRIMARY KEY,
  repo TEXT NOT NULL,
  pr INTEGER NOT NULL,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  version TEXT,
  facts TEXT NOT NULL,
  raw BLOB
) STRICT;
CREATE INDEX round_by_day ON round (repo, day);
CREATE INDEX round_by_pr ON round (repo, pr);

CREATE TABLE finding (
  review_id INTEGER NOT NULL REFERENCES round (review_id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  facts TEXT NOT NULL,
  title TEXT,
  file TEXT,
  line INTEGER,
  PRIMARY KEY (review_id, idx)
) STRICT, WITHOUT ROWID;

CREATE TABLE fix_rate (
  repo TEXT NOT NULL,
  pr INTEGER NOT NULL,
  line TEXT NOT NULL,
  PRIMARY KEY (repo, pr)
) STRICT, WITHOUT ROWID;

CREATE TABLE release (
  version TEXT PRIMARY KEY,
  published_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE pin (
  repo TEXT NOT NULL,
  sha TEXT NOT NULL,
  at TEXT NOT NULL,
  ref TEXT NOT NULL,
  PRIMARY KEY (repo, sha)
) STRICT, WITHOUT ROWID;

-- Where an interrupted backfill goes on. PRs are read from the newest update back.
CREATE TABLE backfill (
  repo TEXT PRIMARY KEY,
  cursor TEXT,
  started_at TEXT NOT NULL,
  done_at TEXT
) STRICT, WITHOUT ROWID;
