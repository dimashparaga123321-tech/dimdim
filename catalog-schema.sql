CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, body TEXT NOT NULL);
INSERT OR IGNORE INTO catalog VALUES (1, 0, '{"revision":0,"content":{"works":{},"texts":{},"hidden":[]}}');
CREATE TABLE IF NOT EXISTS photos (name TEXT PRIMARY KEY, bytes BLOB NOT NULL);
