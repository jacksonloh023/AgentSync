import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fileStore, Team } from './team.mjs';
import * as providers from './providers.mjs';

const files = new Map([
  ['/', ['index.html','text/html']],
  ['/app.js',['app.js','text/javascript']],
  ['/style.css',['style.css','text/css']]
]);
const commands = new Set(['host','send','resume','check','clear','stop']);
const sessionPattern = /^[A-Za-z0-9_-]{43}$/;

export function roomHandler(team, session) {
  if (typeof session !== 'string' || !sessionPattern.test(session)) throw new Error('Missing launch session.');
  const expected = Buffer.from(session);
  return async (req, res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    const json = (code, data) => {
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(data));
    };
    const host = '127.0.0.1:' + req.socket.localPort;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      (req.url !== '/' && ['same-site','cross-site'].includes(req.headers['sec-fetch-site']))) {
      return json(403,{error:'Use the local AgentSync address.'});
    }
    try {
      if (req.method === 'GET' && files.has(req.url)) {
        const [file,type] = files.get(req.url);
        const data = readFileSync(new URL('./public/' + file,import.meta.url));
        res.writeHead(200,{'Content-Type':type + '; charset=utf-8'});
        return res.end(data);
      }
      if (!req.url.startsWith('/api/')) return json(404,{error:'Not found.'});
      const presented = req.headers['x-agentsync'];
      if (!presented || !sessionPattern.test(presented) || !timingSafeEqual(Buffer.from(presented),expected))
        return json(403,{error:'Open AgentSync from the private launcher.'});
      if (req.method === 'GET' && req.url === '/api/state') {
        // Messages are append-only until clear. A fresh ID distinguishes even identical new turns.
        const {messages,...status} = team.state;
        const version = JSON.stringify([status,messages.length,messages.at(-1)?.id]);
        const tag = 'W/"' + createHash('sha256').update(version).digest('base64url') + '"';
        res.setHeader('ETag',tag);
        if (req.headers['if-none-match'] === tag) {
          res.writeHead(304);
          return res.end();
        }
        return json(200,team.state);
      }
      const action = req.url.match(/^\/api\/([a-z]+)$/)?.[1];
      if (req.method !== 'POST' || !commands.has(action)) return json(404,{error:'Not found.'});
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
        return json(403,{error:'Invalid local request.'});
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 40000) return json(413,{error:'Message too large.'});
      }
      let data;
      try { data = JSON.parse(body); }
      catch { return json(400,{error:'Expected a JSON message.'}); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return json(400,{error:'Expected a JSON object.'});
      if (action === 'send') team.send(data.text,data.historyConsent);
      if (action === 'resume') team.resume(data.historyConsent);
      if (action === 'host') team.host(data?.host);
      if (action === 'check') team.check();
      if (action === 'clear') team.clear();
      if (action === 'stop') team.stop();
      json(200,team.state);
    } catch (e) {
      if (e.code) return json(500,{error:'Local storage or network error. Check write access.'});
      json(409,{error:e.message});
    }
  };
}

// The launch credential stays out of HTTP URLs, command lines, server output and the checkout.
const port = 47831;
function launcherFile() {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : join(homedir(),'.local','state');
  if (!base || !isAbsolute(base)) throw new Error('A private local application folder is required.');
  return join(base,'AgentSync','Open AgentSync.html');
}

function removeLauncher(file) {
  if (!existsSync(file)) return false;
  if (!lstatSync(dirname(file)).isDirectory() || !lstatSync(file).isFile()) throw new Error('Invalid launcher path.');
  unlinkSync(file);
  return true;
}

function start(file) {
  const server = createServer({headersTimeout:10000,requestTimeout:20000});
  server.maxConnections = 64;
  server.setTimeout(25000);
  let team, timer;
  function close() {
    clearInterval(timer);
    try {
      if (timer) removeLauncher(file);
    } finally {
      server.close();
      server.closeAllConnections();
      team?.stop();
    }
  }
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? 'Port 47831 is occupied. No browser was opened.' : 'Unable to start AgentSync.');
    process.exitCode = 1;
  });
  // Bind first. A duplicate launch must never open an unrelated listener or change saved history.
  server.listen(port,'127.0.0.1',() => {
    try {
      team = new Team(fileStore(fileURLToPath(new URL('./.local/chat.json',import.meta.url))),providers);
      const session = randomBytes(32).toString('base64url');
      server.on('request',roomHandler(team,session));
      mkdirSync(dirname(file),{recursive:true,mode:0o700});
      if (!lstatSync(dirname(file)).isDirectory()) throw new Error('Invalid launcher folder.');
      const temporary = file + '.' + randomBytes(12).toString('hex');
      const page = '<!doctype html><meta name="referrer" content="no-referrer">' +
        '<meta http-equiv="refresh" content="0;url=http://127.0.0.1:' + port + '/#' + session + '">';
      writeFileSync(temporary,page,{mode:0o600,flag:'wx'});
      try { renameSync(temporary,file); } catch (err) { unlinkSync(temporary); throw err; }
      // Stop is a local file operation. No network command can shut down the server.
      timer = setInterval(() => { if (!existsSync(file)) close(); },500);
      process.once('SIGINT',close);
      process.once('SIGTERM',close);
      console.log('Open the private launcher at',file);
      console.log('Press Ctrl+C to stop the local server.');
      team.check();
      if (process.argv.includes('--open') && process.platform === 'win32') {
        const explorer = join(process.env.SystemRoot,'explorer.exe');
        const child = spawn(explorer,[file],{stdio:'ignore',windowsHide:true});
        child.on('error',() => console.error('Open the launcher file shown above.'));
        child.unref();
      }
    } catch (err) {
      close();
      console.error(err.code ? 'Check permissions on the local app and chat folders.' : err.message);
      process.exitCode = 1;
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = launcherFile();
  if (process.argv.includes('--stop')) {
    console.log(removeLauncher(file) ? 'AgentSync stop requested.' : 'No active launcher found.');
  } else start(file);
}
