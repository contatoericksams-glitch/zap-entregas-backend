'use strict';
const schema = [
 'CREATE TABLE IF NOT EXISTS nx11_test_account (radio_id INTEGER PRIMARY KEY REFERENCES radio(id), password_hash TEXT NOT NULL)',
 'CREATE TABLE IF NOT EXISTS nx11_session (token TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES radio(id), expires BIGINT NOT NULL)',
 "CREATE TABLE IF NOT EXISTS nx11_profile (uid INTEGER PRIMARY KEY REFERENCES radio(id), name TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'reserved', photo TEXT, status TEXT, status_until BIGINT)",
 'CREATE TABLE IF NOT EXISTS nx11_contact (uid INTEGER NOT NULL REFERENCES radio(id), target INTEGER NOT NULL REFERENCES radio(id), favorite INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,target))',
 'CREATE TABLE IF NOT EXISTS nx11_message (id TEXT PRIMARY KEY, sender INTEGER NOT NULL REFERENCES radio(id), recipient INTEGER NOT NULL REFERENCES radio(id), kind TEXT NOT NULL, body TEXT NOT NULL, created BIGINT NOT NULL)',
 'CREATE INDEX IF NOT EXISTS nx11_message_participants ON nx11_message(sender,recipient,created)',
 'CREATE TABLE IF NOT EXISTS nx11_file (id TEXT PRIMARY KEY, sender INTEGER NOT NULL REFERENCES radio(id), recipient INTEGER NOT NULL REFERENCES radio(id), name TEXT NOT NULL, data TEXT NOT NULL, size INTEGER NOT NULL, expires BIGINT NOT NULL)',
 'CREATE INDEX IF NOT EXISTS nx11_file_expiry ON nx11_file(expires)',
 'CREATE TABLE IF NOT EXISTS nx11_channel (id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES radio(id), name TEXT NOT NULL, private INTEGER NOT NULL)',
 'CREATE TABLE IF NOT EXISTS nx11_member (channel TEXT NOT NULL REFERENCES nx11_channel(id), uid INTEGER NOT NULL REFERENCES radio(id), banned INTEGER NOT NULL DEFAULT 0, favorite INTEGER NOT NULL DEFAULT 0, moderator INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(channel,uid))',
 'CREATE TABLE IF NOT EXISTS nx11_report (id TEXT PRIMARY KEY, channel TEXT NOT NULL REFERENCES nx11_channel(id), reporter INTEGER NOT NULL REFERENCES radio(id), target INTEGER NOT NULL REFERENCES radio(id), note TEXT NOT NULL, created BIGINT NOT NULL)'
];
async function openDb(pool, sqlite) {
  const run = pool
    ? (s, ...a) => pool.query(s, a).then(r => r.rows)
    : async (s, ...a) => {
      let args = [];
      s = s.replace(/\$(\d+)/g, (_, n) => { args.push(a[Number(n)-1]); return '?'; });
      const stmt = sqlite.prepare(s);
      if (/^SELECT|RETURNING/i.test(s.trim().split(' ')[0]) || /\bRETURNING\b/i.test(s)) return stmt.all(...args);
      stmt.run(...args); return [];
    };
  for (const statement of schema) await run(statement);
  return run;
}
module.exports = { openDb };
