const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const { pool, init } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'troque-este-segredo-em-producao';
const COOKIE = 'viraliza_token';

app.use(express.json());
app.use(cookieParser());

const isEmail = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function setToken(res, user) {
  const token = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
}

function auth(req, res, next) {
  const token = req.cookies[COOKIE];
  if (!token) return res.status(401).json({ erro: 'nao_autenticado' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ erro: 'token_invalido' });
  }
}

app.post('/api/signup', async (req, res) => {
  const { email, senha } = req.body || {};
  if (!isEmail(email)) return res.status(400).json({ erro: 'email_invalido' });
  if (typeof senha !== 'string' || senha.length < 6)
    return res.status(400).json({ erro: 'senha_curta', msg: 'A senha precisa ter ao menos 6 caracteres.' });
  try {
    const hash = await bcrypt.hash(senha, 10);
    const { rows } = await pool.query(
      'INSERT INTO users (email, senha_hash) VALUES ($1, $2) RETURNING id, email',
      [email.toLowerCase().trim(), hash]
    );
    setToken(res, rows[0]);
    res.json({ ok: true, email: rows[0].email });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ erro: 'email_existe', msg: 'Esse e-mail já tem conta.' });
    console.error(e);
    res.status(500).json({ erro: 'servidor' });
  }
});

app.post('/api/login', async (req, res) => {
  const { email, senha } = req.body || {};
  if (!isEmail(email) || typeof senha !== 'string')
    return res.status(400).json({ erro: 'dados_invalidos' });
  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase().trim()]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(senha, user.senha_hash)))
      return res.status(401).json({ erro: 'credenciais', msg: 'E-mail ou senha incorretos.' });
    setToken(res, user);
    res.json({ ok: true, email: user.email });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: 'servidor' });
  }
});

app.post('/api/logout', (req, res) => {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  res.json({ email: req.user.email });
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use(express.static(path.join(__dirname, 'public')));

init()
  .then(() => {
    app.listen(PORT, () => console.log(`VIRALIZA no ar na porta ${PORT}`));
  })
  .catch((e) => {
    console.error('Falha ao iniciar banco:', e);
    process.exit(1);
  });
