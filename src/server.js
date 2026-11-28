// Starts two listeners: the web app (WEB_PORT, default 8080) and the device push receiver (PUSH_PORT, default 87).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { apiHandler } from './api.js';
import { admsHandler } from './adms.js';

const WEB_PORT = +process.env.WEB_PORT || 8080;
const PUSH_PORT = +process.env.PUSH_PORT || 87;
const PUBLIC = path.resolve(import.meta.dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function staticFile(req, res) {
  const p = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  let file = path.join(PUBLIC, p);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

const web = http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) return apiHandler(req, res);
  if (req.url.toLowerCase().startsWith('/iclock/')) return admsHandler(req, res); // devices may also push here
  staticFile(req, res);
});
const push = http.createServer((req, res) => admsHandler(req, res).catch((e) => { console.error(e); res.end('ERROR'); }));

web.listen(WEB_PORT, () => console.log(`Web app:        http://localhost:${WEB_PORT}`));
push.listen(PUSH_PORT, () => console.log(`Device push:    http://<this-pc-ip>:${PUSH_PORT}/iclock/cdata`))
  .on('error', (e) => console.error(`Could not open push port ${PUSH_PORT}: ${e.message}` + (e.code === 'EACCES' ? ' (ports below 1024 need admin/root rights, or set PUSH_PORT)' : '')));
