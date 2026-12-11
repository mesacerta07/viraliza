const fs = require('fs');
const path = require('path');

// Armazenamento simples de usuários em arquivo JSON (sem banco externo).
const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
const file = path.join(dir, 'users.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { users: [], nextId: 1 };
  }
}

function save(db) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 2));
}

async function init() {
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) save({ users: [], nextId: 1 });
}

function findUser(email) {
  const db = load();
  return db.users.find((u) => u.email === email) || null;
}

function createUser(email, senha_hash) {
  const db = load();
  if (db.users.find((u) => u.email === email)) {
    const e = new Error('email ja existe');
    e.code = 'DUP';
    throw e;
  }
  const user = { id: db.nextId++, email, senha_hash, criado_em: new Date().toISOString() };
  db.users.push(user);
  save(db);
  return user;
}

module.exports = { init, findUser, createUser };
