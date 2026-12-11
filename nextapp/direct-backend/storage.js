'use strict';

const { randomInt } = require('node:crypto');
const { openAccounts } = require('./accounts');
const schema = `
  CREATE TABLE IF NOT EXISTS radio (
    id INTEGER PRIMARY KEY CHECK (id BETWEEN 10000 AND 99999),
    credential TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL
  )
`;

async function openStorage({deliverEmail, testPool} = {}) {
  const url = process.env.DATABASE_URL;
  let byId, byCredential, insert, rename, accounts, pool, sqlite;
  if (url || testPool) {
    const { Pool } = require('pg');
    pool = testPool || new Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5000 });
    await pool.query(schema);
    pool.on('error', () => console.error('Database connection lost'));
    {
      accounts = await openAccounts(pool, deliverEmail || (async ({ purpose, email, token, radioId }) => {
        if (!process.env.NEXTAPP_MAIL_API_KEY || !process.env.NEXTAPP_MAIL_FROM) throw new Error('Email delivery unavailable');
        const verify = purpose === 'verify';
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          signal: AbortSignal.timeout(10000),
          headers: {
            Authorization: 'Bearer ' + process.env.NEXTAPP_MAIL_API_KEY,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: process.env.NEXTAPP_MAIL_FROM,
            to: [email],
            subject: verify ? 'Confirme seu e-mail no NEXTAPP' : 'Recupere sua conta NEXTAPP',
            text: 'Seu NEXT ID é ' + radioId + '. Seu código é ' + token + '. Ele expira em 20 minutos.'
          })
        });
        if (!response.ok) throw new Error('Email delivery unavailable');
      }));
    }
    byId = async id => (await pool.query('SELECT id, name FROM radio WHERE id = $1', [id])).rows[0];
    byCredential = async key => (await pool.query(
      'SELECT id, name FROM radio WHERE credential = $1', [key])).rows[0];
    insert = async (id, key, name) => (await pool.query(
      'INSERT INTO radio VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, key, name])).rowCount;
    rename = (id, name) => pool.query('UPDATE radio SET name = $2 WHERE id = $1', [id, name]);
  } else {
    const { DatabaseSync } = require('node:sqlite');
    const database = sqlite = new DatabaseSync(process.env.NEXTAPP_DB || 'nextapp.sqlite');
    database.exec(schema);
    const findId = database.prepare('SELECT id, name FROM radio WHERE id = ?');
    const findCredential = database.prepare('SELECT id, name FROM radio WHERE credential = ?');
    const create = database.prepare('INSERT OR IGNORE INTO radio VALUES (?, ?, ?)');
    const update = database.prepare('UPDATE radio SET name = ? WHERE id = ?');
    byId = id => findId.get(id);
    byCredential = key => findCredential.get(key);
    insert = (id, key, name) => create.run(id, key, name).changes;
    rename = (id, name) => update.run(name, id);
  }
  return {
    accounts: process.env.NEXTAPP_MAIL_API_KEY && process.env.NEXTAPP_MAIL_FROM ? accounts : undefined, verifiedAccounts: accounts, pool, sqlite,
    byId,
    byCredential,
    rename,
    async create(key, name) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const id = randomInt(10000, 100000);
        const label = name || ('Rádio ' + id);
        if (await insert(id, key, label)) return { id, name: label };
        const existing = await byCredential(key);
        if (existing) return existing;
      }
      return null;
    }
  };
}

module.exports = { openStorage };
