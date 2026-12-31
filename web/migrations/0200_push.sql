-- Web Push (worker/push, ARCHITECTURE.md § Push): alerts with no tab open.
-- Nothing here is written until someone turns alerts on.

-- A browser that asked for alerts: the address its push service gave it and
-- the keys that encrypt to it (RFC 8291). Deleted when alerts go off there,
-- at sign-out, with the account, when the push service says it's gone, and
-- after 60 days without a visit (a session's length).
CREATE TABLE push_subscriptions (
  endpoint TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,   -- epoch ms, like every time here
  seen_at INTEGER NOT NULL       -- the last visit that confirmed it
) WITHOUT ROWID;

CREATE INDEX push_subscriptions_user ON push_subscriptions (user_id, endpoint);

-- The teams whose games alert each person with a subscription: their synced
-- settings run through the app's own rule (src/data/following.ts `alertTeams`),
-- kept here so a goal finds its people without reading anyone's settings.
CREATE TABLE push_follows (
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (team_id, user_id)
) WITHOUT ROWID;

CREATE INDEX push_follows_user ON push_follows (user_id);

-- What the cron looks at, and when next: a league's scoreboard ("nfl",
-- "eng.1") or a soccer club's fixtures ("espn-soccer-359"), which say which
-- scoreboard to look at.
CREATE TABLE push_looks (
  id TEXT NOT NULL PRIMARY KEY,
  look_at INTEGER NOT NULL,
  fresh_until INTEGER NOT NULL DEFAULT 0  -- a look after this has missed too much: what changed is history, not news
) WITHOUT ROWID;

CREATE INDEX push_looks_due ON push_looks (look_at);

-- Each watched game as last seen, to compare the next look with.
CREATE TABLE push_games (
  board TEXT NOT NULL,
  id TEXT NOT NULL,
  start INTEGER NOT NULL,
  event TEXT NOT NULL,           -- the ScoreEvent, as JSON
  version INTEGER NOT NULL,      -- goes up with each change: two looks at once can't both tell it
  run TEXT NOT NULL,             -- the look that wrote it
  told TEXT,                     -- the last alert's words: a feed that flickers doesn't repeat itself
  PRIMARY KEY (board, id)
) WITHOUT ROWID;

-- An alert on its way out, one per game (a newer one replaces it), and how
-- far down its list of people it has got.
CREATE TABLE push_alerts (
  game TEXT NOT NULL PRIMARY KEY,
  run TEXT NOT NULL,             -- the look that made it
  message TEXT NOT NULL,         -- what the browser gets, as JSON
  teams TEXT NOT NULL,           -- both sides' team IDs, a JSON array
  created_at INTEGER NOT NULL,
  after_user TEXT NOT NULL DEFAULT '',
  after_endpoint TEXT NOT NULL DEFAULT ''
) WITHOUT ROWID;
