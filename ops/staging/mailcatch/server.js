'use strict';
// Staging mail capture: accepts any SMTP session (EHLO/AUTH PLAIN|LOGIN/MAIL/RCPT/DATA/RSET/NOOP/QUIT),
// stores every message as an .eml file, and serves a read-only JSON view over HTTP.
// No relaying, ever: nothing in this file opens an outbound connection.
const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.MAIL_DIR || '/mail';
const SMTP_PORT = Number(process.env.SMTP_PORT || 2525);
const HTTP_PORT = Number(process.env.HTTP_PORT || 8025);
const MAX_BYTES = 10 * 1024 * 1024;
fs.mkdirSync(DIR, { recursive: true });

let counter = fs.readdirSync(DIR).filter((f) => f.endsWith('.eml')).length;

net.createServer((socket) => {
  socket.setTimeout(60_000, () => socket.destroy());
  let buffer = '';
  let data = null; // array of chunks while in DATA mode
  let size = 0;
  let from = '';
  let rcpt = [];
  let authStep = null;
  const reply = (line) => socket.write(line + '\r\n');
  reply('220 mailcatch ESMTP ready');
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    buffer += chunk.toString('latin1');
    if (buffer.length > 1_000_000) { socket.destroy(); return; } // a line without CRLF must not grow forever
    for (let i = buffer.indexOf('\r\n'); i !== -1; i = buffer.indexOf('\r\n')) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      if (data) {
        if (line === '.') { save(); data = null; reply('250 2.0.0 queued'); continue; }
        size += line.length + 2;
        if (size <= MAX_BYTES) data.push(line.startsWith('..') ? line.slice(1) : line);
        continue;
      }
      if (authStep) { authStep = authStep === 'user' ? 'pass' : null; reply(authStep ? '334 UGFzc3dvcmQ6' : '235 2.7.0 ok'); continue; }
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO') { socket.write('250-mailcatch\r\n250-AUTH PLAIN LOGIN\r\n250-SIZE ' + MAX_BYTES + '\r\n250 8BITMIME\r\n'); }
      else if (cmd === 'HELO') reply('250 mailcatch');
      else if (cmd === 'AUTH') {
        const parts = line.split(/\s+/);
        if (/^LOGIN$/i.test(parts[1]) && !parts[2]) { authStep = 'user'; reply('334 VXNlcm5hbWU6'); }
        else reply('235 2.7.0 ok');
      }
      else if (cmd === 'MAIL') { from = (/<([^>]*)>/.exec(line) || [, ''])[1]; rcpt = []; reply('250 2.1.0 ok'); }
      else if (cmd === 'RCPT') { rcpt.push((/<([^>]*)>/.exec(line) || [, ''])[1]); reply('250 2.1.5 ok'); }
      else if (cmd === 'DATA') { data = []; size = 0; reply('354 end with <CRLF>.<CRLF>'); }
      else if (cmd === 'RSET') { from = ''; rcpt = []; reply('250 2.0.0 ok'); }
      else if (cmd === 'NOOP') reply('250 2.0.0 ok');
      else if (cmd === 'QUIT') { reply('221 2.0.0 bye'); socket.end(); }
      else reply('502 5.5.2 command not implemented');
    }
  });
  function save() {
    counter += 1;
    const name = String(counter).padStart(4, '0') + '-' + Date.now() + '.eml';
    const header = 'X-Staging-Envelope-From: ' + from + '\r\nX-Staging-Envelope-To: ' + rcpt.join(',') + '\r\n';
    fs.writeFileSync(path.join(DIR, name), header + data.join('\r\n') + '\r\n');
  }
}).listen(SMTP_PORT, '0.0.0.0');

function summarize(file, n) {
  const raw = fs.readFileSync(path.join(DIR, file), 'latin1');
  const head = raw.slice(0, raw.indexOf('\r\n\r\n') === -1 ? raw.length : raw.indexOf('\r\n\r\n')).replace(/\r\n[ \t]+/g, ' ');
  const h = (k) => ((new RegExp('^' + k + ':\\s*(.*)$', 'im')).exec(head) || [, ''])[1];
  return { n, file, size: raw.length, date: h('Date'), from: h('From'), to: h('X-Staging-Envelope-To') || h('To'), subject: h('Subject') };
}
const files = () => fs.readdirSync(DIR).filter((f) => f.endsWith('.eml')).sort();

http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  const url = new URL(req.url, 'http://x');
  const list = files();
  if (url.pathname === '/list') {
    let rows = list.map((f, i) => summarize(f, i + 1));
    const to = url.searchParams.get('to');
    if (to) rows = rows.filter((r) => r.to.toLowerCase().includes(to.toLowerCase()));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(rows));
    return;
  }
  const m = /^\/msg\/(\d+)$/.exec(url.pathname);
  if (m && list[Number(m[1]) - 1]) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=latin1', 'Cache-Control': 'no-store' })
      .end(fs.readFileSync(path.join(DIR, list[Number(m[1]) - 1])));
    return;
  }
  res.writeHead(404).end();
}).listen(HTTP_PORT, '0.0.0.0');
