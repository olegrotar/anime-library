// Репетиция без Google: приложение на двух адресах (5181, 5182), общий поддельный Диск и вход. Запуск: node tests/serve.mjs .
import http from 'node:http'; import { readFile } from 'node:fs/promises'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const root = path.resolve(process.argv[2]);
const { createFakeDrive } = await import(pathToFileURL(path.join(root, 'tests/fake-drive.js')));
const fake = createFakeDrive(); let mode = ''; let delay = 0;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const config = `export const GOOGLE_CLIENT_ID='test';export const GOOGLE_SCRIPT='http://localhost:5190/gsi.js';export const GOOGLE_API='http://localhost:5190';`;
const gsi = `window.google={accounts:{oauth2:{hasGrantedAllScopes:()=>true,initTokenClient:c=>({requestAccessToken(){fetch('http://localhost:5190/test/login').then(r=>r.json()).then(m=>setTimeout(()=>m.mode?c.error_callback({type:m.mode}):c.callback({access_token:'good'+Date.now(),expires_in:3600}),300))}})}}};`;
const body = async (q) => { const parts = []; for await (const c of q) parts.push(c); return Buffer.concat(parts).toString('utf8'); };
for (const port of [5181, 5182]) http.createServer(async (q, r) => {
  const p = new URL(q.url, 'http://x').pathname; const file = path.join(root, p === '/' ? 'index.html' : p);
  if (p === '/js/config.js') { r.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); r.end(config); return; }
  try { const data = await readFile(file); r.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }); r.end(data); } catch { r.writeHead(404); r.end(); }
}).listen(port, '127.0.0.1');
http.createServer(async (q, r) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*, Authorization, Content-Type', 'Access-Control-Allow-Methods': '*' };
  const url = `http://localhost:5190${q.url}`; const { pathname, searchParams } = new URL(url);
  if (q.method === 'OPTIONS') { r.writeHead(200, cors); r.end(); return; }
  if (pathname === '/gsi.js') { r.writeHead(200, { 'Content-Type': 'text/javascript' }); r.end(gsi); return; }
  if (pathname === '/test/login') { r.writeHead(200, cors); r.end(JSON.stringify({ mode })); return; }
  if (pathname === '/test/set') { mode = searchParams.get('login') ?? mode; delay = Number(searchParams.get('delay') ?? delay);
    if (searchParams.has('content')) Object.assign(fake.main(), { content: searchParams.get('content'), headRevisionId: `t${Date.now()}` });
    if (searchParams.has('trash')) fake.main().trashed = true;
    r.writeHead(200, cors); r.end('ok'); return; }
  if (pathname === '/test/get') { r.writeHead(200, cors); r.end(JSON.stringify([...fake.files.values()].map((f) => ({ ...f, content: undefined, items: (() => { try { return JSON.parse(f.content).items.length; } catch { return null; } })() })))); return; }
  const text = await body(q); if (delay) await new Promise((d) => setTimeout(d, delay));
  const a = await fake.handle({ method: q.method, url, headers: q.headers, body: text }); r.writeHead(a.status, { ...cors, 'Content-Type': 'application/json' }); r.end(a.body);
}).listen(5190, '127.0.0.1');
console.log('готово');
