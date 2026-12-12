const fs = require('fs');
const path = require('path');

const databaseUrl = process.env.DATABASE_URL;
const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
const file = path.join(dir, 'users.json');
let pool;

function emptyDb() {
  return { users: [], content: [], templates: [], schedules: [], nextId: 1 };
}

function load() {
  try {
    const db = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...emptyDb(), ...db };
  } catch {
    return emptyDb();
  }
}

function save(db) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 2));
}

async function init() {
  if (!databaseUrl) {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(file)) save(emptyDb());
    return;
  }
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false } });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      senha_hash TEXT NOT NULL,
      criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS studio_items (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      collection TEXT NOT NULL CHECK (collection IN ('content','templates','schedules')),
      data JSONB NOT NULL,
      criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS studio_items_user_collection_idx
      ON studio_items(user_id, collection, criado_em DESC);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS confirmation_token TEXT;
  `);
}

async function findUser(email) {
  if (pool) return (await pool.query('SELECT * FROM users WHERE email = $1', [email])).rows[0] || null;
  return load().users.find((user) => user.email === email) || null;
}

async function createUser(email, senha_hash, confirmation_token = null) {
  if (pool) {
    try {
      return (await pool.query(
        'INSERT INTO users(email, senha_hash, email_verified, confirmation_token) VALUES($1,$2,FALSE,$3) RETURNING *', [email, senha_hash, confirmation_token]
      )).rows[0];
    } catch (error) {
      if (error.code === '23505') error.code = 'DUP';
      throw error;
    }
  }
  const db = load();
  if (db.users.some((user) => user.email === email)) {
    const error = new Error('email já existe');
    error.code = 'DUP';
    throw error;
  }
  const user = { id: db.nextId++, email, senha_hash, email_verified: false, confirmation_token, criado_em: new Date().toISOString() };
  db.users.push(user);
  save(db);
  return user;
}

async function verifyUser(token) {
  if (pool) {
    const result = await pool.query(
      'UPDATE users SET email_verified = TRUE, confirmation_token = NULL WHERE confirmation_token = $1 RETURNING *', [token]
    );
    return result.rows[0] || null;
  }
  const db = load();
  const user = db.users.find((item) => item.confirmation_token === token);
  if (!user) return null;
  user.email_verified = true;
  user.confirmation_token = null;
  save(db);
  return user;
}

async function listForUser(collection, userId) {
  if (pool) {
    const result = await pool.query(
      `SELECT id, data, criado_em FROM studio_items
       WHERE user_id = $1 AND collection = $2 ORDER BY criado_em DESC`, [userId, collection]
    );
    return result.rows.map((row) => ({ id: Number(row.id), ...row.data, criado_em: row.criado_em }));
  }
  return load()[collection].filter((item) => item.user_id === userId);
}

async function createForUser(collection, userId, data) {
  if (pool) {
    const result = await pool.query(
      `INSERT INTO studio_items(user_id, collection, data) VALUES($1,$2,$3)
       RETURNING id, data, criado_em`, [userId, collection, data]
    );
    const row = result.rows[0];
    return { id: Number(row.id), ...row.data, criado_em: row.criado_em };
  }
  const db = load();
  const item = { id: db.nextId++, user_id: userId, ...data, criado_em: new Date().toISOString() };
  db[collection].push(item);
  save(db);
  return item;
}

async function removeForUser(collection, userId, id) {
  if (pool) {
    const result = await pool.query(
      'DELETE FROM studio_items WHERE id = $1 AND user_id = $2 AND collection = $3',
      [id, userId, collection]
    );
    return result.rowCount > 0;
  }
  const db = load();
  const index = db[collection].findIndex((item) => item.id === id && item.user_id === userId);
  if (index < 0) return false;
  db[collection].splice(index, 1);
  save(db);
  return true;
}

module.exports = { init, findUser, createUser, verifyUser, listForUser, createForUser, removeForUser };
