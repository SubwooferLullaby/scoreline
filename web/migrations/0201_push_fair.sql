-- An alert that replaces one still going out carries on from where that one
-- was and comes round to where it began, so the same people aren't last every
-- time: `stop_*` is where it began ('' for the top of the list), `wrapped` is
-- 1 once it has started again from the top.
ALTER TABLE push_alerts ADD COLUMN stop_user TEXT NOT NULL DEFAULT '';
ALTER TABLE push_alerts ADD COLUMN stop_endpoint TEXT NOT NULL DEFAULT '';
ALTER TABLE push_alerts ADD COLUMN wrapped INTEGER NOT NULL DEFAULT 0;

-- When a game that was on went missing from its scoreboard, null while it's there.
ALTER TABLE push_games ADD COLUMN missing_since INTEGER;
