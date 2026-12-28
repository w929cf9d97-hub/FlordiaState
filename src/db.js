const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('./config');

const dbPath = path.resolve(config.databasePath);
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS guild_config (
    guild_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (guild_id, key)
  );
  CREATE TABLE IF NOT EXISTS rank_roles (
    guild_id TEXT NOT NULL, role_id TEXT NOT NULL, level INTEGER NOT NULL CHECK(level > 0),
    PRIMARY KEY (guild_id, role_id), UNIQUE (guild_id, level)
  );
  CREATE TABLE IF NOT EXISTS staff_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    target_id TEXT NOT NULL, actor_id TEXT NOT NULL, action TEXT NOT NULL,
    reason TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX IF NOT EXISTS staff_actions_target ON staff_actions(guild_id, target_id, id DESC);
  CREATE TABLE IF NOT EXISTS moderation_cases (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    target_id TEXT NOT NULL, actor_id TEXT NOT NULL, action TEXT NOT NULL,
    reason TEXT NOT NULL, expires_at INTEGER, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE IF NOT EXISTS blacklists (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL, actor_id TEXT NOT NULL,
    reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS loa_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL,
    reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    reviewer_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL UNIQUE, opener_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    closed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS suggestions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    channel_id TEXT, message_id TEXT, author_id TEXT NOT NULL,
    text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE IF NOT EXISTS suggestion_votes (
    suggestion_id INTEGER NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL, vote INTEGER NOT NULL CHECK(vote IN (-1,1)),
    PRIMARY KEY (suggestion_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS polls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL, message_id TEXT, question TEXT NOT NULL,
    options TEXT NOT NULL, ends_at INTEGER, status TEXT NOT NULL DEFAULT 'open'
  );
  CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL, option_index INTEGER NOT NULL,
    PRIMARY KEY (poll_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS giveaways (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL, message_id TEXT, prize TEXT NOT NULL,
    ends_at INTEGER NOT NULL, winner_id TEXT, status TEXT NOT NULL DEFAULT 'open'
  );
  CREATE TABLE IF NOT EXISTS giveaway_entries (
    giveaway_id INTEGER NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL, PRIMARY KEY (giveaway_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS verification_challenges (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
    method TEXT NOT NULL CHECK(method IN ('code','math')),
    prompt TEXT NOT NULL, answer TEXT NOT NULL, expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS staff_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL, answers TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    reviewer_id TEXT, review_note TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    reviewed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS staff_applications_pending ON staff_applications(guild_id, status, id DESC);
  CREATE TABLE IF NOT EXISTS scheduled_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL, creator_id TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL, starts_at INTEGER NOT NULL, message_id TEXT,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','started','cancelled')),
    reminder_1h_sent INTEGER NOT NULL DEFAULT 0,
    reminder_15m_sent INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX IF NOT EXISTS scheduled_events_due ON scheduled_events(status, starts_at);
  CREATE TABLE IF NOT EXISTS user_xp (
    guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0, last_message_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS user_xp_leaderboard ON user_xp(guild_id, xp DESC);
  CREATE TABLE IF NOT EXISTS level_banners (
    guild_id TEXT NOT NULL, level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 5000),
    image_url TEXT NOT NULL, message_template TEXT NOT NULL,
    PRIMARY KEY (guild_id, level)
  );
`);

const statements = {
  getConfig: db.prepare('SELECT value FROM guild_config WHERE guild_id=? AND key=?'),
  setConfig: db.prepare(`INSERT INTO guild_config(guild_id,key,value) VALUES(?,?,?)
    ON CONFLICT(guild_id,key) DO UPDATE SET value=excluded.value`),
  getRanks: db.prepare('SELECT role_id, level FROM rank_roles WHERE guild_id=? ORDER BY level'),
  getRank: db.prepare('SELECT level FROM rank_roles WHERE guild_id=? AND role_id=?'),
  setRank: db.prepare(`INSERT INTO rank_roles(guild_id,role_id,level) VALUES(?,?,?)
    ON CONFLICT(guild_id,role_id) DO UPDATE SET level=excluded.level`),
  removeRank: db.prepare('DELETE FROM rank_roles WHERE guild_id=? AND role_id=?'),
  addStaffAction: db.prepare('INSERT INTO staff_actions(guild_id,target_id,actor_id,action,reason,details) VALUES(?,?,?,?,?,?)'),
  addModerationCase: db.prepare('INSERT INTO moderation_cases(guild_id,target_id,actor_id,action,reason,expires_at) VALUES(?,?,?,?,?,?)'),
  getStaffHistory: db.prepare('SELECT * FROM staff_actions WHERE guild_id=? AND target_id=? ORDER BY id DESC LIMIT 20'),
  addBlacklist: db.prepare(`INSERT INTO blacklists(guild_id,user_id,actor_id,reason) VALUES(?,?,?,?)
    ON CONFLICT(guild_id,user_id) DO UPDATE SET actor_id=excluded.actor_id, reason=excluded.reason, created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`),
  getBlacklist: db.prepare('SELECT * FROM blacklists WHERE guild_id=? AND user_id=?'),
  listBlacklist: db.prepare('SELECT * FROM blacklists WHERE guild_id=? ORDER BY created_at DESC LIMIT 25'),
  removeBlacklist: db.prepare('DELETE FROM blacklists WHERE guild_id=? AND user_id=?'),
  addLoa: db.prepare('INSERT INTO loa_requests(guild_id,user_id,start_date,end_date,reason) VALUES(?,?,?,?,?)'),
  getLoa: db.prepare('SELECT * FROM loa_requests WHERE guild_id=? AND id=?'),
  updateLoa: db.prepare("UPDATE loa_requests SET status=?,reviewer_id=? WHERE guild_id=? AND id=? AND status='pending'"),
  getOpenGiveaways: db.prepare("SELECT * FROM giveaways WHERE status='open'"),
  getPoll: db.prepare("SELECT * FROM polls WHERE guild_id=? AND id=? AND status='open'"),
  getGiveaway: db.prepare("SELECT * FROM giveaways WHERE guild_id=? AND id=? AND status='open'")
};

function getConfig(guildId, key) {
  return statements.getConfig.get(guildId, key)?.value || config.defaults[key] || null;
}

function setConfig(guildId, key, value) {
  if (value === null || value === undefined) {
    db.prepare('DELETE FROM guild_config WHERE guild_id=? AND key=?').run(guildId, key);
  } else {
    statements.setConfig.run(guildId, key, String(value));
  }
}

function audit(guildId, targetId, actorId, action, reason, details = {}) {
  statements.addStaffAction.run(guildId, targetId, actorId, action, reason, JSON.stringify(details));
}

module.exports = { db, statements, getConfig, setConfig, audit };
