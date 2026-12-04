CREATE TABLE IF NOT EXISTS config (
    mode TEXT PRIMARY KEY CHECK (mode IN ('demo', 'event')),
    limits TEXT NOT NULL CHECK (json_valid(limits)),
    draw TEXT,
    event_enabled INTEGER NOT NULL DEFAULT 0 CHECK (event_enabled IN (0, 1)),
    revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS marks (
    mode TEXT NOT NULL REFERENCES config(mode),
    team TEXT NOT NULL,
    station TEXT NOT NULL CHECK (station IN ('A', 'B', 'C')),
    result TEXT CHECK (result IS NULL OR json_valid(result)),
    version INTEGER NOT NULL CHECK (version > 0),
    PRIMARY KEY (mode, team, station)
);

-- Version updates, including clears, invalidate any earlier championship draw.
CREATE TRIGGER IF NOT EXISTS marks_insert_invalidates_draw
AFTER INSERT ON marks
BEGIN
    UPDATE config SET draw = NULL, revision = revision + 1 WHERE mode = NEW.mode;
END;

CREATE TRIGGER IF NOT EXISTS marks_update_invalidates_draw
AFTER UPDATE OF version ON marks
BEGIN
    UPDATE config SET draw = NULL, revision = revision + 1 WHERE mode = NEW.mode;
END;
