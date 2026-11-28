// Pretends to be an eSSL AiFace device pushing over ADMS.
//   node scripts/simulate.js [SN] [host:port] PIN[@HH:MM] PIN[@HH:MM] ...
// Example: node scripts/simulate.js DEVA001 localhost:87 9001@09:00 1001@09:05 1002@09:25
const [sn = 'DEVA001', host = 'localhost:87', ...items] = process.argv.slice(2);
const base = `http://${host}/iclock`;
// fetch() refuses port 87 (it is on the browser "bad ports" list), so use node:http.
import http from 'node:http';
const req = (url, body) => new Promise((ok, no) => {
  const r = http.request(url, { method: body ? 'POST' : 'GET' }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => ok(d)); });
  r.on('error', no); r.end(body);
});
const day = new Date().toLocaleString('sv-SE').slice(0, 10);
const now = () => new Date().toLocaleString('sv-SE').slice(11, 19);

const hs = await req(`${base}/cdata?SN=${sn}&options=all&pushver=2.4.1`);
console.log('Handshake:\n' + hs);
if (items.length) {
  const lines = items.map((it) => {
    const [pin, t] = it.split('@');
    return [pin, `${day} ${t ? t + ':00' : now()}`, 0, 15, 0, 0].join('\t');
  });
  console.log('ATTLOG ->', await req(`${base}/cdata?SN=${sn}&table=ATTLOG&Stamp=${Date.now()}`, lines.join('\n')));
}
console.log('getrequest ->', await req(`${base}/getrequest?SN=${sn}`));
