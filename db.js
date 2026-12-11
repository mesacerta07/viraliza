const fs = require('fs');
const path = require('path');

// Armazenamento simples de usuários em arquivo JSON (sem banco externo).
const dir = process.env.DATA_DIR || path.join(__dirname, 'data');
const file = path.join(dir, 'users.json');

function load() {
  try {
    const db = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      users: db.users || [],
      content: db.content || [],
      templates: db.templates || [],
      schedules: db.schedules || [],
      nextId: db.nextId || 1,
    };
  } catch {
    return emptyDb();
  }
}

function emptyDb() {
  return { users: [], content: [], templates: [], schedules: [], nextId: 1 };
}

function save(db) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(db, null, 2));
}

async function init() {
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) save(emptyDb());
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

function listForUser(collection, userId) {
  return load()[collection].filter((item) => item.user_id === userId);
}

function createForUser(collection, userId, data) {
  const db = load();
  const item = {
    id: db.nextId++,
    user_id: userId,
    ...data,
    criado_em: new Date().toISOString(),
  };
  db[collection].push(item);
  save(db);
  return item;
}

function removeForUser(collection, userId, id) {
  const db = load();
  const index = db[collection].findIndex((item) => item.id === id && item.user_id === userId);
  if (index < 0) return false;
  db[collection].splice(index, 1);
  save(db);
  return true;
}

module.exports = { init, findUser, createUser, listForUser, createForUser, removeForUser };
