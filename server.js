const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { init, findUser, createUser, verifyUser, listForUser, createForUser, removeForUser } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'troque-este-segredo-em-producao';
const COOKIE = 'viraliza_token';
const APP_URL = process.env.APP_URL || 'https://viraliza-fdm5.onrender.com';
const runFile = promisify(execFile);
const YT_DLP_PATH = process.env.YT_DLP_PATH || path.join(__dirname, 'vendor', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const extractorHosts = /(^|\.)(instagram\.com|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch)$/i;

async function sendConfirmation(email, token) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM)
    throw Object.assign(new Error('O envio de e-mail ainda não foi conectado pelo administrador.'), { code: 'EMAIL_NOT_CONFIGURED' });
  const link = `${APP_URL}/api/confirm?token=${encodeURIComponent(token)}`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: [email],
      subject: 'Confirme sua conta no Viraliza Studio',
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto"><h1>Confirme sua conta</h1><p>Você está a um passo de acessar o Viraliza Studio.</p><p><a href="${link}" style="display:inline-block;background:#bdf63d;color:#101500;padding:14px 20px;border-radius:9px;text-decoration:none;font-weight:bold">Confirmar meu e-mail</a></p><p>Se você não criou esta conta, ignore esta mensagem.</p></div>`,
    }),
  });
  if (!response.ok) throw new Error('O serviço de e-mail recusou o envio.');
}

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
    if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM)
      return res.status(503).json({ erro: 'email_nao_configurado', msg: 'A confirmação por e-mail ainda está sendo conectada. Tente novamente em breve.' });
    const hash = await bcrypt.hash(senha, 10);
    const token = crypto.randomBytes(32).toString('hex');
    const user = await createUser(email.toLowerCase().trim(), hash, token);
    await sendConfirmation(user.email, token);
    res.json({ ok: true, confirmationRequired: true, email: user.email });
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
    if (user.email_verified === false)
      return res.status(403).json({ erro: 'email_nao_confirmado', msg: 'Confirme seu e-mail antes de entrar.' });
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

app.get('/api/confirm', async (req, res) => {
  const token = String(req.query.token || '');
  if (!/^[a-f0-9]{64}$/.test(token)) return res.redirect('/?confirmation=invalid');
  const user = await verifyUser(token);
  res.redirect(user ? '/?confirmation=success' : '/?confirmation=invalid');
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

function profileUrl(network, value) {
  const raw = String(value || '').trim();
  let username = raw.replace(/^@/, '').replace(/\/$/, '');
  try {
    const parsed = new URL(raw);
    username = parsed.pathname.split('/').filter(Boolean)[0] || '';
    if (network === 'tiktok') username = username.replace(/^@/, '');
  } catch {}
  if (!/^[a-zA-Z0-9._-]{2,64}$/.test(username)) throw new Error('Digite um perfil público válido.');
  if (network === 'instagram') return { username, url: `https://www.instagram.com/${username}/` };
  if (network === 'tiktok') return { username, url: `https://www.tiktok.com/@${username}` };
  throw new Error('A busca por perfil está disponível para Instagram e TikTok.');
}

app.get('/api/profile-search', auth, async (req, res) => {
  try {
    const network = String(req.query.network || '').toLowerCase();
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const profile = profileUrl(network, req.query.profile);
    if (!fs.existsSync(YT_DLP_PATH)) throw new Error('O conector de pesquisa ainda não está disponível no servidor.');
    const { stdout } = await runFile(YT_DLP_PATH, [
      '--skip-download', '--no-warnings', '--no-progress', '--playlist-end', String(limit),
      '--dump-single-json', profile.url,
    ], { timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
    const data = JSON.parse(stdout);
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const videos = entries.map((entry, index) => {
      let url = entry.webpage_url || entry.original_url || entry.url || '';
      if (!/^https?:\/\//i.test(url) && entry.id) {
        url = network === 'instagram'
          ? `https://www.instagram.com/reel/${entry.id}/`
          : `https://www.tiktok.com/@${profile.username}/video/${entry.id}`;
      }
      const thumbnail = entry.thumbnail || (Array.isArray(entry.thumbnails) ? entry.thumbnails.map(item => item.url).filter(Boolean).pop() : '');
      return { id: String(entry.id || index + 1), title: String(entry.title || entry.description || `Vídeo ${index + 1}`).slice(0, 140), url, thumbnail: /^https?:\/\//i.test(thumbnail || '') ? thumbnail : '' };
    }).filter(video => /^https?:\/\//i.test(video.url));
    if (!videos.length) throw new Error('Nenhum vídeo público foi encontrado nesse perfil.');
    res.json({ profile: profile.username, network, videos });
  } catch (error) {
    const detail = `${error.stderr || ''} ${error.message || ''}`;
    const message = /login|cookie|private|restricted|challenge/i.test(detail)
      ? 'A rede social bloqueou a consulta desse perfil. Tente um perfil público ou use Colar links.'
      : (error.message || 'Não foi possível pesquisar esse perfil.');
    res.status(400).json({ msg: message });
  }
});

function privateAddress(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 ||
      (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168);
  }
  return ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:');
}

async function checkedUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('URL inválida.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Use um link HTTP ou HTTPS.');
  const addresses = await dns.lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(x => privateAddress(x.address))) throw new Error('Endereço não permitido.');
  return url;
}

async function resolveMediaUrl(pageUrl) {
  if (!extractorHosts.test(pageUrl.hostname)) return pageUrl;
  if (!fs.existsSync(YT_DLP_PATH)) throw new Error('O extrator de vídeos ainda não está disponível no servidor.');
  try {
    const { stdout } = await runFile(YT_DLP_PATH, [
      '--no-playlist', '--no-warnings', '--no-progress',
      '-f', 'best[ext=mp4][acodec!=none]/best[acodec!=none]/best',
      '--get-url', pageUrl.href,
    ], { timeout: 90000, maxBuffer: 1024 * 1024 });
    const directUrl = stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean);
    if (!directUrl) throw new Error('Nenhum vídeo público foi encontrado nesse link.');
    return checkedUrl(directUrl);
  } catch (error) {
    const detail = `${error.stderr || ''} ${error.message || ''}`;
    if (/login|cookie|private|not available|restricted/i.test(detail))
      throw new Error('A rede social restringiu esse vídeo. Use um vídeo público que não exija login.');
    throw new Error('Não foi possível extrair esse vídeo público. Confira o link e tente novamente.');
  }
}

function downloadError(res, message) {
  const safe = String(message || 'Não foi possível baixar.').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  if ((res.req.headers.accept || '').includes('text/html')) {
    return res.status(400).send(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Viraliza</title><style>body{margin:0;background:#08090b;color:#f5f5f5;font:18px Arial;display:grid;place-items:center;min-height:100vh}.box{max-width:620px;margin:24px;padding:32px;border:1px solid #2c3038;border-radius:18px;background:#121419}h1{margin-top:0}p{color:#b8bfca;line-height:1.5}a{display:inline-block;margin-top:12px;padding:14px 22px;border-radius:10px;background:#b9ff32;color:#071000;text-decoration:none;font-weight:700}</style><div class="box"><h1>Não foi possível baixar</h1><p>${safe}</p><a href="/dashboard.html">Voltar ao Viraliza</a></div></html>`);
  }
  return res.status(400).json({ msg: message || 'Não foi possível baixar.' });
}

app.get('/api/download', auth, async (req, res) => {
  try {
    let url = await checkedUrl(String(req.query.url || ''));
    url = await resolveMediaUrl(url);
    let remote;
    for (let i = 0; i < 4; i++) {
      remote = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': 'Viraliza-Studio/1.0' } });
      if (![301, 302, 303, 307, 308].includes(remote.status)) break;
      const location = remote.headers.get('location');
      if (!location) throw new Error('Redirecionamento inválido.');
      url = await checkedUrl(new URL(location, url).href);
    }
    if (!remote?.ok) throw new Error(`O arquivo respondeu com erro ${remote?.status || ''}.`);
    const type = (remote.headers.get('content-type') || '').split(';')[0].toLowerCase();
    if (!type.startsWith('video/') && type !== 'application/octet-stream')
      throw new Error('Esse endereço não é um link direto de arquivo de vídeo.');
    const declared = Number(remote.headers.get('content-length') || 0);
    if (declared > 250 * 1024 * 1024) throw new Error('O limite é 250 MB por vídeo.');
    const extension = ({ 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' })[type] || 'mp4';
    res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="viraliza-${Date.now()}.${extension}"`, 'X-Content-Type-Options': 'nosniff' });
    const reader = remote.body.getReader();
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 250 * 1024 * 1024) throw new Error('O limite é 250 MB por vídeo.');
      if (!res.write(Buffer.from(value))) await new Promise(resolve => res.once('drain', resolve));
    }
    res.end();
  } catch (error) {
    if (!res.headersSent) downloadError(res, error.message);
    else res.destroy(error);
  }
});

app.use(express.static(path.join(__dirname, 'public')));

init()
  .then(() => {
    app.listen(PORT, () => console.log(`VIRALIZA no ar na porta ${PORT}`));
  })
  .catch((e) => {
    console.error('Falha ao iniciar:', e);
    process.exit(1);
  });
