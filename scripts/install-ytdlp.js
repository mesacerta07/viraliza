const fs = require('fs');
const path = require('path');
const https = require('https');

const assets = { linux: 'yt-dlp_linux', win32: 'yt-dlp.exe', darwin: 'yt-dlp_macos' };
const asset = assets[process.platform];
if (!asset) process.exit(0);

const target = path.join(__dirname, '..', 'vendor', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
fs.mkdirSync(path.dirname(target), { recursive: true });

function download(url, redirects = 0) {
  if (redirects > 8) throw new Error('Muitos redirecionamentos ao instalar o extrator.');
  https.get(url, { headers: { 'User-Agent': 'Viraliza-Build/1.0' } }, response => {
    if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
      response.resume();
      return download(new URL(response.headers.location, url).href, redirects + 1);
    }
    if (response.statusCode !== 200) throw new Error(`Falha ao instalar o extrator: HTTP ${response.statusCode}`);
    const file = fs.createWriteStream(target, { mode: 0o755 });
    response.pipe(file);
    file.on('finish', () => file.close(() => fs.chmodSync(target, 0o755)));
  }).on('error', error => {
    console.error(error);
    process.exitCode = 1;
  });
}

download('https://github.com/yt-dlp/yt-dlp/releases/latest/download/' + asset);
