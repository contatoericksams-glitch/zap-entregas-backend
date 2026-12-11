'use strict';

const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(scrypt);

const schema = `
  CREATE TABLE IF NOT EXISTS nextapp_accounts (
    radio_id INTEGER PRIMARY KEY REFERENCES radio(id),
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS nextapp_email_tokens (
    token_hash TEXT PRIMARY KEY,
    purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
    radio_id INTEGER NOT NULL REFERENCES radio(id),
    email TEXT NOT NULL,
    password_hash TEXT,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '20 minutes',
    UNIQUE (purpose, radio_id)
  );
`;

function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(password, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 });
  return salt + ':' + hash.toString('hex');
}

async function matchesPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await derive(password, salt, expected.length, { N: 32768, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(actual, expected);
}

const validPassword = password => typeof password === 'string' &&
  password.length >= 12 && Buffer.byteLength(password) <= 256;

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function openAccounts(pool, deliverEmail) {
  await pool.query(schema);
  async function issue(purpose, radioId, email, passwordHash) {
    const token = randomBytes(24).toString('base64url');
    const tokenHash = sha(token);
    await pool.query(`
      INSERT INTO nextapp_email_tokens (token_hash, purpose, radio_id, email, password_hash)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (purpose, radio_id) DO UPDATE SET token_hash = EXCLUDED.token_hash,
        email = EXCLUDED.email, password_hash = EXCLUDED.password_hash,
        expires_at = EXCLUDED.expires_at
      WHERE nextapp_email_tokens.expires_at <= now() + interval '19 minutes'
      RETURNING token_hash
    `, [tokenHash, purpose, radioId, email, passwordHash]).then(async result => {
      if (!result.rowCount) return;
      try {
        await deliverEmail({ purpose, email, token, radioId });
      } catch (error) {
        await pool.query('DELETE FROM nextapp_email_tokens WHERE token_hash = $1', [tokenHash]);
        throw error;
      }
    });
  }

  return {
    async register(radioId, address, password) {
      const email = normalizeEmail(address);
      if (!email || !validPassword(password)) return false;
      const existing = await pool.query(
        'SELECT 1 FROM nextapp_accounts WHERE email = $1 OR radio_id = $2', [email, radioId]);
      if (!existing.rowCount) await issue('verify', radioId, email, await hashPassword(password));
      return true;
    },
    async verify(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(token)) return false;
      const result = await pool.query(`
        WITH consumed AS (
          DELETE FROM nextapp_email_tokens
          WHERE token_hash = $1 AND purpose = 'verify' AND expires_at > now()
          RETURNING radio_id, email, password_hash
        )
        INSERT INTO nextapp_accounts (radio_id, email, password_hash)
        SELECT radio_id, email, password_hash FROM consumed
        ON CONFLICT DO NOTHING
      `, [sha(token)]);
      return result.rowCount === 1;
    },
    async login(radioId, password) {
      if (!Number.isInteger(radioId) || !validPassword(password)) return false;
      const result = await pool.query(
        'SELECT password_hash FROM nextapp_accounts WHERE radio_id = $1', [radioId]);
      if (!result.rowCount) {
        await derive(password, 'nextapp-login-placeholder', 64, { N: 32768, maxmem: 64 * 1024 * 1024 });
        return false;
      }
      return matchesPassword(password, result.rows[0].password_hash);
    },
    async recover(address) {
      const email = normalizeEmail(address);
      if (!email) return false;
      const result = await pool.query('SELECT radio_id FROM nextapp_accounts WHERE email = $1', [email]);
      if (result.rowCount) await issue('reset', result.rows[0].radio_id, email, null);
      return true;
    },
    async reset(token, password, revokeSessions = false) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(token) || !validPassword(password)) return false;
      const result = await pool.query(`
        WITH consumed AS (
          DELETE FROM nextapp_email_tokens
          WHERE token_hash = $1 AND purpose = 'reset' AND expires_at > now()
          RETURNING radio_id
        )
        , changed AS (
          UPDATE nextapp_accounts SET password_hash = $2
          FROM consumed WHERE nextapp_accounts.radio_id = consumed.radio_id
          RETURNING nextapp_accounts.radio_id
        )
        ${revokeSessions ? ', revoked AS (DELETE FROM nx11_session WHERE uid IN (SELECT radio_id FROM changed))' : ''}
        SELECT radio_id FROM changed
      `, [sha(token), await hashPassword(password)]);
      return revokeSessions ? result.rows[0]?.radio_id : result.rowCount === 1;
    }
  };
}

module.exports = { openAccounts, hashPassword, matchesPassword, validPassword };
