// eSSL / ZKTeco ADMS ("iclock" push) receiver. Point the device's Cloud Server / ADMS
// setting at this machine's IP, port 87. Endpoints (".aspx" variants are accepted too):
//   GET  /iclock/cdata?SN=..        handshake, returns push options
//   POST /iclock/cdata?SN=..&table=ATTLOG   attendance logs (PIN \t time \t status \t verify ...)
//   GET  /iclock/getrequest?SN=..   device polls for commands
//   POST /iclock/devicecmd?SN=..    device reports command results
import { all, get, run, setting } from './db.js';
import { ingest } from './engine.js';

const now = () => new Date().toLocaleString('sv-SE').slice(0, 19);
const text = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(body); };
const readBody = (req) => new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c).toString('utf8'))); });

export async function admsHandler(req, res) {
  const url = new URL(req.url, 'http://device');
  const path = url.pathname.toLowerCase().replace(/\.aspx$/, '');
  const sn = (url.searchParams.get('SN') || url.searchParams.get('sn') || '').trim();
  if (!path.startsWith('/iclock/')) return text(res, 404, 'Not found');
  if (!sn) return text(res, 400, 'Missing SN');

  // Register / touch device.
  let dev = get('SELECT * FROM devices WHERE sn = ?', sn);
  if (!dev) {
    if (!setting(0, 'auto_register_devices')) return text(res, 403, 'Unknown device');
    const only = all('SELECT id FROM companies');
    run('INSERT INTO devices (sn, name, company_id) VALUES (?,?,?)', sn, 'Device ' + sn, only.length === 1 ? only[0].id : null);
    dev = get('SELECT * FROM devices WHERE sn = ?', sn);
  }
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0];
  const info = url.searchParams.get('INFO');
  run('UPDATE devices SET last_seen = ?, ip = ?, info = COALESCE(?, info) WHERE sn = ?', now(), ip, info, sn);

  const body = req.method === 'POST' ? await readBody(req) : '';

  if (path === '/iclock/cdata' && req.method === 'GET') {
    return text(res, 200, [
      `GET OPTION FROM: ${sn}`,
      `ATTLOGStamp=${dev.attlog_stamp || 'None'}`, 'OPERLOGStamp=9999', 'ATTPHOTOStamp=None',
      'ErrorDelay=30', 'Delay=10', 'TransTimes=00:00;14:05', 'TransInterval=1',
      'TransFlag=TransData AttLog', 'Realtime=1', 'Encrypt=None', '',
    ].join('\n'));
  }

  if (path === '/iclock/cdata' && req.method === 'POST') {
    const table = (url.searchParams.get('table') || '').toUpperCase();
    if (table === 'ATTLOG') {
      const rows = body.split(/\r?\n/).filter((l) => l.trim()).map((line) => {
        const [pin, ts, status, verify] = line.split('\t');
        return { pin, ts, status, verify, raw: line };
      });
      ingest(sn, rows);
      const stamp = url.searchParams.get('Stamp');
      if (stamp) run('UPDATE devices SET attlog_stamp = ? WHERE sn = ?', stamp, sn);
      return text(res, 200, `OK: ${rows.length}`);
    }
    return text(res, 200, 'OK'); // OPERLOG, USERINFO, ATTPHOTO... acknowledged, not stored
  }

  if (path === '/iclock/getrequest') {
    const cmds = all("SELECT * FROM device_commands WHERE sn = ? AND status = 'pending' ORDER BY id LIMIT 10", sn);
    for (const c of cmds) run("UPDATE device_commands SET status = 'sent', sent_at = ? WHERE id = ?", now(), c.id);
    return text(res, 200, cmds.length ? cmds.map((c) => `C:${c.id}:${c.cmd}`).join('\n') + '\n' : 'OK');
  }

  if (path === '/iclock/devicecmd') {
    for (const line of body.split(/\r?\n/).filter(Boolean)) {
      const p = new URLSearchParams(line);
      if (p.get('ID')) run("UPDATE device_commands SET status = 'done', result = ? WHERE id = ? AND sn = ?", line, p.get('ID'), sn);
    }
    return text(res, 200, 'OK');
  }

  return text(res, 200, 'OK'); // /iclock/ping and anything else
}
