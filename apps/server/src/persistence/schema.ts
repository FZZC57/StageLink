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
  `CREATE TABLE station_members (
    id TEXT PRIMARY KEY, station_id TEXT NOT NULL REFERENCES stations,
    name TEXT NOT NULL, invited_at INTEGER NOT NULL, arrived_at INTEGER,
    UNIQUE(station_id, id)
  );
  INSERT INTO station_members(id,station_id,name,invited_at,arrived_at)
    SELECT station_id,station_id,'原岗位人员',0,NULL FROM sessions WHERE station_id IS NOT NULL;

  CREATE TEMP TABLE legacy_invite_members AS
    SELECT token_hash,station_id,'legacy-invite-' || lower(hex(randomblob(16))) AS member_id,expires_at
    FROM invites;
  INSERT INTO station_members(id,station_id,name,invited_at,arrived_at)
    SELECT member_id,station_id,'原岗位待加入人员',0,NULL FROM legacy_invite_members;

  ALTER TABLE invites RENAME TO invites_v1;
  CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY, station_id TEXT NOT NULL REFERENCES stations,
    member_id TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
    FOREIGN KEY(station_id, member_id) REFERENCES station_members(station_id, id)
  );
  INSERT INTO invites(token_hash,station_id,member_id,expires_at)
    SELECT token_hash,station_id,member_id,expires_at FROM legacy_invite_members;
  DROP TABLE legacy_invite_members;
  DROP TABLE invites_v1;

  ALTER TABLE sessions RENAME TO sessions_v1;
  DROP INDEX one_station_session;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT REFERENCES users, station_id TEXT REFERENCES stations,
    member_id TEXT, expires_at INTEGER NOT NULL,
    CHECK ((user_id IS NOT NULL AND station_id IS NULL AND member_id IS NULL)
      OR (user_id IS NULL AND station_id IS NOT NULL AND member_id IS NOT NULL)),
    FOREIGN KEY(station_id, member_id) REFERENCES station_members(station_id, id)
  );
  INSERT INTO sessions(token_hash,user_id,station_id,member_id,expires_at)
    SELECT token_hash,user_id,station_id,station_id,expires_at FROM sessions_v1;
  DROP TABLE sessions_v1;
  CREATE UNIQUE INDEX one_member_session ON sessions(member_id) WHERE member_id IS NOT NULL;
  CREATE INDEX members_by_station ON station_members(station_id);`,
  `ALTER TABLE station_members ADD COLUMN has_joined INTEGER NOT NULL DEFAULT 0 CHECK(has_joined IN (0,1));
  -- 补发会重新创建邀请码，退出会删除会话。旧版加入事件仅记录岗位和姓名，同名时一并保留。
  UPDATE station_members SET has_joined=1
  WHERE arrived_at IS NOT NULL OR id=station_id
    OR id IN (SELECT member_id FROM sessions WHERE member_id IS NOT NULL)
    OR id NOT IN (SELECT member_id FROM invites)
    OR ('station/' || id) IN (SELECT actor FROM requests)
    OR (station_id, name || ' 已加入岗位') IN (
      SELECT station_id,json_extract(payload,'$.summary') FROM events WHERE type='staff.joined'
    );`,
  `ALTER TABLE invites ADD COLUMN public_version TEXT NOT NULL DEFAULT '';
  UPDATE invites SET public_version=lower(hex(randomblob(16)));`,
  `ALTER TABLE command_targets ADD COLUMN tracks_members INTEGER NOT NULL DEFAULT 0
    CHECK(tracks_members IN (0,1));
  CREATE TABLE command_member_receipts (
    command_id TEXT NOT NULL, station_id TEXT NOT NULL, member_id TEXT NOT NULL,
    acknowledged_at INTEGER,
    PRIMARY KEY(command_id,station_id,member_id),
    FOREIGN KEY(command_id,station_id) REFERENCES command_targets(command_id,station_id),
    FOREIGN KEY(station_id,member_id) REFERENCES station_members(station_id,id) ON DELETE CASCADE
  );
  CREATE INDEX receipts_by_member ON command_member_receipts(station_id,member_id);`,
  `ALTER TABLE station_members ADD COLUMN replaced_at INTEGER;`,
  `PRAGMA defer_foreign_keys = ON;
  -- 原唯一约束覆盖全部岗位。保留行编号及所有外键引用，改为仅在用岗位名称唯一。
  CREATE TEMP TABLE saved_stations AS SELECT rowid AS original_rowid,* FROM stations;
  DROP TABLE stations;
  CREATE TABLE stations (
    id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities,
    name TEXT NOT NULL, description TEXT NOT NULL, readiness TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '', removed_at INTEGER, UNIQUE(activity_id, id)
  );
  INSERT INTO stations(rowid,id,activity_id,name,description,readiness,note)
    SELECT original_rowid,id,activity_id,name,description,readiness,note FROM saved_stations;
  DROP TABLE saved_stations;
  CREATE UNIQUE INDEX active_station_names ON stations(activity_id,name) WHERE removed_at IS NULL;
  ALTER TABLE sessions ADD COLUMN join_invite_hash TEXT;`,
  `CREATE TABLE command_revisions (
    command_id TEXT PRIMARY KEY REFERENCES commands(id), reason TEXT NOT NULL,
    replacement_id TEXT UNIQUE REFERENCES commands(id)
  );
  CREATE TABLE cancelled_targets(command_id TEXT NOT NULL, station_id TEXT NOT NULL,
    PRIMARY KEY(command_id,station_id), FOREIGN KEY(command_id,station_id) REFERENCES command_targets(command_id,station_id));`,
  `ALTER TABLE station_members ADD COLUMN retired_at INTEGER
    CHECK(retired_at IS NULL OR replaced_at IS NULL);`,
  `CREATE TABLE invitation_batches (
    station_id TEXT NOT NULL REFERENCES stations(id), request_hash TEXT NOT NULL,
    member_count INTEGER NOT NULL, salt TEXT NOT NULL,
    PRIMARY KEY(station_id, request_hash)
  );`,
  `-- 旧版本可能在截止后、扫描前归档岗位。只修正历史时间足以判定的目标。
  CREATE TEMP TABLE archived_expiries AS
    SELECT t.activity_id,t.command_id,t.station_id,c.content,
      a.seq + row_number() OVER (PARTITION BY a.id ORDER BY s.removed_at,c.id,s.id) AS seq
    FROM command_targets t JOIN commands c ON c.id=t.command_id
    JOIN stations s ON s.id=t.station_id JOIN activities a ON a.id=t.activity_id
    WHERE t.status='PENDING' AND c.ack_deadline<=s.removed_at
      AND NOT EXISTS (SELECT 1 FROM cancelled_targets x WHERE x.command_id=c.id AND x.station_id=s.id);
  UPDATE command_targets SET status='EXPIRED'
    WHERE (command_id,station_id) IN (SELECT command_id,station_id FROM archived_expiries);
  -- 事件记在本次校正的实际时间，保留原有事件和时间线。
  INSERT INTO events(event_id,activity_id,seq,station_id,type,server_time,payload)
    SELECT lower(hex(randomblob(16))),activity_id,seq,station_id,'command.expiryCorrected',
      CAST(round(unixepoch('subsec')*1000) AS INTEGER),
      json_object('stationId',station_id,'commandId',command_id,'summary','历史校正：归档时已逾期 · ' || content)
    FROM archived_expiries;
  UPDATE activities SET seq=corrected.last_seq FROM
    (SELECT activity_id,max(seq) AS last_seq FROM archived_expiries GROUP BY activity_id) corrected
    WHERE activities.id=corrected.activity_id;
  DROP TABLE archived_expiries;`,
  `-- 记录问题发生时上报人的称呼；旧记录只有自由文本或岗位名，保留未知。
  ALTER TABLE stations ADD COLUMN issue_reported_by TEXT;
  ALTER TABLE stations ADD COLUMN issue_reported_at INTEGER;
  ALTER TABLE command_targets ADD COLUMN issue_reported_by TEXT;
  ALTER TABLE command_targets ADD COLUMN issue_reported_at INTEGER;`,
  `CREATE TABLE member_addressed_commands (
    command_id TEXT PRIMARY KEY NOT NULL REFERENCES commands(id)
  );`,
];
