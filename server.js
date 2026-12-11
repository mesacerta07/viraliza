const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const { init, findUser, createUser, listForUser, createForUser, removeForUser } = require('./db');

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
  if (!isEmail(email)) return res.status(400).json({ erro: 'email_invalido', msg: 'Digite um e-mail válido.' });
  if (typeof senha !== 'string' || senha.length < 6)
    return res.status(400).json({ erro: 'senha_curta', msg: 'A senha precisa ter ao menos 6 caracteres.' });
  try {
    const hash = await bcrypt.hash(senha, 10);
    const user = await createUser(email.toLowerCase().trim(), hash);
    setToken(res, user);
    res.json({ ok: true, email: user.email });
  } catch (e) {
    if (e.code === 'DUP') return res.status(409).json({ erro: 'email_existe', msg: 'Esse e-mail já tem conta.' });
    console.error(e);
    res.status(500).json({ erro: 'servidor', msg: 'Erro no servidor. Tente de novo.' });
  }
});

app.post('/api/login', async (req, res) => {
  const { email, senha } = req.body || {};
  if (!isEmail(email) || typeof senha !== 'string')
    return res.status(400).json({ erro: 'dados_invalidos', msg: 'Preencha e-mail e senha.' });
  try {
    const user = await findUser(email.toLowerCase().trim());
    if (!user || !(await bcrypt.compare(senha, user.senha_hash)))
      return res.status(401).json({ erro: 'credenciais', msg: 'E-mail ou senha incorretos.' });
    setToken(res, user);
    res.json({ ok: true, email: user.email });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: 'servidor', msg: 'Erro no servidor. Tente de novo.' });
  }
});

app.post('/api/logout', (req, res) => {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  res.json({ email: req.user.email });
});

const collections = new Set(['content', 'templates', 'schedules']);

app.get('/api/:collection', auth, async (req, res, next) => {
  if (!collections.has(req.params.collection)) return next();
  res.json(await listForUser(req.params.collection, req.user.id));
});

app.post('/api/:collection', auth, async (req, res, next) => {
  const { collection } = req.params;
  if (!collections.has(collection)) return next();
  const body = req.body || {};
  if (collection === 'content') {
    if (!body.titulo || !body.url) return res.status(400).json({ msg: 'Informe título e URL do conteúdo.' });
    return res.status(201).json(await createForUser(collection, req.user.id, {
      titulo: String(body.titulo).slice(0, 120), url: String(body.url).slice(0, 1000),
      tipo: String(body.tipo || 'video').slice(0, 30), status: 'pronto',
    }));
  }
  if (collection === 'templates') {
    if (!body.nome) return res.status(400).json({ msg: 'Informe o nome do template.' });
    return res.status(201).json(await createForUser(collection, req.user.id, {
      nome: String(body.nome).slice(0, 80), arroba: String(body.arroba || '').slice(0, 80),
      headline: String(body.headline || '').slice(0, 180),
    }));
  }
  if (!body.content_id || !body.publicar_em)
    return res.status(400).json({ msg: 'Escolha o conteúdo e a data de publicação.' });
  const date = new Date(body.publicar_em);
  if (Number.isNaN(date.getTime())) return res.status(400).json({ msg: 'Data inválida.' });
  const content = (await listForUser('content', req.user.id)).find((item) => item.id === Number(body.content_id));
  if (!content) return res.status(404).json({ msg: 'Conteúdo não encontrado.' });
  return res.status(201).json(await createForUser(collection, req.user.id, {
    content_id: content.id, titulo: content.titulo, publicar_em: date.toISOString(),
    rede: String(body.rede || 'rascunho').slice(0, 30), status: 'agendado',
  }));
});

app.delete('/api/:collection/:id', auth, async (req, res, next) => {
  if (!collections.has(req.params.collection)) return next();
  const ok = await removeForUser(req.params.collection, req.user.id, Number(req.params.id));
  res.status(ok ? 200 : 404).json(ok ? { ok: true } : { msg: 'Item não encontrado.' });
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use(express.static(path.join(__dirname, 'public')));

init()
  .then(() => {
    app.listen(PORT, () => console.log(`VIRALIZA no ar na porta ${PORT}`));
  })
  .catch((e) => {
    console.error('Falha ao iniciar:', e);
    process.exit(1);
  });
