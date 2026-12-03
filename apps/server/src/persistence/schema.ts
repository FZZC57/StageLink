export const migrations = [
  `CREATE TABLE users (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL
  );
  CREATE TABLE activities (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users,
    name TEXT NOT NULL, type TEXT NOT NULL, location TEXT NOT NULL,
    starts_at TEXT NOT NULL, description TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE stations (
    id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities,
    name TEXT NOT NULL, description TEXT NOT NULL, readiness TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '', UNIQUE(activity_id, name), UNIQUE(activity_id, id)
  );
  CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY, station_id TEXT NOT NULL UNIQUE REFERENCES stations, expires_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users, station_id TEXT REFERENCES stations,
    expires_at INTEGER NOT NULL, CHECK ((user_id IS NULL) != (station_id IS NULL))
  );
  CREATE UNIQUE INDEX one_station_session ON sessions (station_id) WHERE station_id IS NOT NULL;
  CREATE TABLE commands (
    id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities, content TEXT NOT NULL,
    ack_deadline INTEGER, created_at INTEGER NOT NULL, UNIQUE(activity_id, id)
  );
  CREATE TABLE command_targets (
    activity_id TEXT NOT NULL, command_id TEXT NOT NULL, station_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING','ACKNOWLEDGED','COMPLETED','EXPIRED')),
    acknowledged_at INTEGER, completed_at INTEGER,
    PRIMARY KEY(command_id, station_id),
    FOREIGN KEY(activity_id, command_id) REFERENCES commands(activity_id, id),
    FOREIGN KEY(activity_id, station_id) REFERENCES stations(activity_id, id)
  );
  CREATE INDEX targets_by_station ON command_targets(activity_id, station_id);
  CREATE TABLE events (
    event_id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities, seq INTEGER NOT NULL,
    station_id TEXT, type TEXT NOT NULL, server_time INTEGER NOT NULL, payload TEXT NOT NULL,
    UNIQUE(activity_id, seq), FOREIGN KEY(activity_id, station_id) REFERENCES stations(activity_id, id)
  );
  CREATE TABLE requests (
    activity_id TEXT NOT NULL REFERENCES activities, actor TEXT NOT NULL, request_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(activity_id, actor, request_id)
  );
  CREATE TABLE seeds (name TEXT PRIMARY KEY);`,
  `CREATE TABLE command_targets_v2 (
    activity_id TEXT NOT NULL, command_id TEXT NOT NULL, station_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING','ACKNOWLEDGED','BLOCKED','COMPLETED','EXPIRED')),
    acknowledged_at INTEGER, completed_at INTEGER,
    issue_note TEXT NOT NULL DEFAULT '',
    CHECK ((status='BLOCKED') = (issue_note<>'')),
    PRIMARY KEY(command_id, station_id),
    FOREIGN KEY(activity_id, command_id) REFERENCES commands(activity_id, id),
    FOREIGN KEY(activity_id, station_id) REFERENCES stations(activity_id, id)
  );
  INSERT INTO command_targets_v2(activity_id,command_id,station_id,status,acknowledged_at,completed_at)
    SELECT activity_id,command_id,station_id,status,acknowledged_at,completed_at FROM command_targets;
  DROP TABLE command_targets;
  ALTER TABLE command_targets_v2 RENAME TO command_targets;
  CREATE INDEX targets_by_station ON command_targets(activity_id, station_id);`,
];
