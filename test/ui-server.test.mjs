import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { linkSync, mkdtempSync, rmSync, rmdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roomHandler } from '../server.mjs';
import { Team, fileStore } from '../team.mjs';

// No real client or account is used. Each turn waits for an explicit test reply.
function fixture(store = {load: () => ({host:'codex', messages:[]}), save() {}}) {
  const calls = [];
  const provider = {
    async probe(id) { return {ready:true, detail:id + ' test session'}; },
    chat(id, prompt, signal) {
      const turn = Promise.withResolvers();
      calls.push({id, prompt, signal, ...turn});
      return turn.promise;
    }
  };
  const team = new Team(store, provider);
  async function reply(text) {
    const turn = calls.at(-1);
    turn.resolve(text);
    // Team.exchange awaits this same promise before advancing to its next turn.
    await turn.promise;
  }
  return {team, calls, provider, reply};
}

function savedChat(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agentsync-test-'));
  const path = join(dir, 'chat.json');
  t.after(() => {
    rmSync(path, {force:true});
    rmSync(path + '.tmp', {force:true});
    rmdirSync(dir);
  });
  return path;
}

test('Codex starts as host and sending requires two successful, completed checks', async () => {
  const {team, provider, calls} = fixture();
  assert.equal(team.state.host, 'codex');
  assert.deepEqual(team.state.messages, []);
  assert.equal(team.state.active, null);
  assert.throws(() => team.host('unknown'), /Codex or Gemini/);
  assert.throws(() => team.send('test'), /connections/);
  const ok = provider.probe;
  provider.probe = async id => {
    if (id === 'gemini') throw new Error('Sign in to Gemini');
    return ok(id);
  };
  const checking = team.check();
  assert.equal(team.state.checking, true);
  await checking;
  assert.equal(team.state.agents.codex.ready, true);
  assert.deepEqual(team.state.agents.gemini, {ready:false, detail:'Sign in to Gemini'});
  assert.throws(() => team.send('test'), /connections/);
  provider.probe = ok;
  await team.check();
  assert.equal(team.state.agents.gemini.ready, true);
  for (const text of ['  ', null, 'a'.repeat(6001)]) assert.throws(() => team.send(text), /message/);
  assert.equal(calls.length, 0);
});

test('an in-flight transfer keeps the original peer and puts the new host in charge of the conclusion', async () => {
  const {team, calls, reply} = fixture();
  await team.check();
  team.send('  Choose a plan  ');
  assert.deepEqual(team.state.active, {agent:'codex', phase:'lead', turn:1});
  assert.throws(() => team.send('duplicate'), /already running/);
  assert.throws(() => team.clear(), /Stop/);
  team.host('gemini');
  assert.equal(calls[0].signal.aborted, false);
  await reply('Proposal A. Gemini, any concerns?');
  assert.equal(team.state.active.phase, 'reply');
  assert.match(calls[1].prompt, /Proposal A/);
  assert.match(calls[1].prompt, /Choose a plan/);
  await reply('Consider the delay.');
  assert.deepEqual(team.state.active, {agent:'gemini', phase:'final', turn:3});
  assert.match(calls[2].prompt, /Consider the delay/);
  assert.match(calls[2].prompt, /Proposal A/);
  assert.doesNotMatch(calls[2].prompt, /is now hosting/);
  team.host('codex'); // A final answer already running is never replaced.
  await reply('Choose A with a buffer.');
  await team.finished;
  assert.equal(team.state.host, 'codex');
  assert.equal(team.state.active, null);
  assert.equal(team.state.messages.at(-1).author, 'gemini');
  assert.deepEqual(calls.map(c => c.id), ['codex','gemini','gemini']);
  team.send('Continue please');
  assert.equal(calls[3].id, 'codex');
  assert.match(calls[3].prompt, /Choose A with a buffer/);
  team.stop();
  await reply('ignored');
});

test('resuming after restart skips finished work and uses the newly selected host', async t => {
  const path = savedChat(t);
  const first = fixture(fileStore(path));
  await first.team.check();
  first.team.send('Name a robot');
  await first.reply('Sprout Scout');
  first.team.stop();
  await first.reply('late');
  const {team, calls, reply} = fixture(fileStore(path));
  assert.equal(team.state.paused.next,1);
  assert.throws(()=>team.resume());
  await team.check();
  team.host('gemini');
  assert.throws(()=>team.resume(),/history/i);
  assert.equal(calls.length,0);
  team.resume(team.state.historyConsent);
  assert.equal(team.state.historyConsent,null);
  assert.equal(team.state.active.phase,'reply');
  assert.match(calls[0].prompt,/Sprout Scout/);
  await reply('Tagline');
  await reply('Sprout Scout — Tagline');
  await team.finished;
  assert.equal(team.state.paused,null);
  assert.deepEqual(calls.map(c=>c.id),['gemini','gemini']);
  assert.throws(()=>team.resume());
});

test('a stopped turn cannot add a stale reply or disrupt the next run', async () => {
  const {team, calls, reply} = fixture();
  await team.check();
  team.send('Old task');
  await reply('Old lead');
  const old = team.finished;
  const review = calls[1];
  team.stop();
  assert.equal(review.signal.aborted, true);
  assert.equal(team.state.active, null);
  assert.equal(team.state.messages[1].text, 'Old lead');
  team.clear();
  team.host('gemini');
  team.send('New task');
  review.resolve('Obsolete answer');
  await old;
  assert.equal(team.state.active.agent, 'gemini');
  assert.deepEqual(team.state.messages.map(m => m.text), ['New task']);
  await reply('New lead');
  await reply('New review');
  await reply('New result');
  await team.finished;
  assert.deepEqual(calls.slice(2).map(c => c.id), ['gemini','codex','gemini']);
  assert.deepEqual(team.state.messages.map(m => m.text), ['New task','New lead','New review','New result']);
});

test('a failed provider pauses without retrying or moving to another provider', async () => {
  const {team, calls, reply} = fixture();
  await team.check();
  team.send('Task');
  await reply('Proposal');
  calls[1].reject(new Error('Plan limit reached'));
  await team.finished;
  assert.equal(team.state.active, null);
  assert.equal(team.state.error, 'Plan limit reached');
  assert.equal(team.state.agents.gemini.ready, false);
  assert.equal(team.state.agents.codex.ready, true);
  assert.throws(() => team.send('Again'), /connections/);
  assert.equal(calls.length, 2);
  await team.check();
  assert.equal(team.state.error, null);
  assert.equal(team.state.agents.gemini.ready, true);
  assert.equal(calls.length, 2);
});

test('disk state preserves the host and completed messages, and clears without resetting the host', async t => {
  const path = savedChat(t);
  const reload = () => fixture(fileStore(path)).team;
  const {team, reply} = fixture(fileStore(path));
  await team.check();
  team.host('gemini');
  team.send('你好');
  for (const text of ['Idea', 'Review', 'Consensus']) await reply(text);
  await team.finished;
  const restored = reload();
  assert.equal(restored.state.host, 'gemini');
  assert.equal(restored.state.agents.codex.ready, false);
  assert.deepEqual(restored.state.messages, JSON.parse(JSON.stringify(team.state.messages)));
  restored.clear();
  assert.deepEqual(reload().state.messages, []);
  assert.equal(reload().state.host, 'gemini');
});

test('a restart reports interrupted work once and never resubmits it', t => {
  const path = savedChat(t);
  fileStore(path).save({host:'codex', messages:[{author:'user', text:'Incomplete'}], inProgress:true});
  for (let i = 0; i < 2; i++) {
    const {team, calls} = fixture(fileStore(path));
    assert.equal(team.state.active, null);
    assert.equal(team.state.messages.length, 2);
    assert.match(team.state.messages.at(-1).text, /interrupted/);
    assert.equal(calls.length, 0);
  }
});

test('sharing saved messages requires confirmation for the latest connection check', async () => {
  const {team,calls,reply} = fixture();
  await team.check();
  team.send('First account');
  for (const text of ['Opening','Review','Final']) await reply(text);
  await team.finished;
  await team.check();
  const old = team.state.historyConsent;
  assert.ok(old);
  await team.check();
  assert.notEqual(team.state.historyConsent,old);
  for (const stale of [undefined,true,old]) assert.throws(()=>team.send('Next',stale),/history/i);
  assert.equal(calls.length,3);
  team.send('Next',team.state.historyConsent);
  assert.equal(calls.length,4);
  team.stop();
  await reply('ignored');
  await team.check();
  team.clear();
  assert.equal(team.state.historyConsent,null);
});

test('a failed clear leaves the visible transcript intact', async () => {
  const {team,reply} = fixture();
  await team.check();
  team.send('Keep until cleared');
  team.stop();
  await reply('late');
  const before = structuredClone(team.state);
  team.store.save = () => { throw new Error('Disk full'); };
  assert.throws(()=>team.clear());
  assert.deepEqual(team.state,before);
});

test('failed initial persistence cannot consume history confirmation or dispatch a turn', async () => {
  const {team,calls} = fixture({
    load:()=>({host:'codex',messages:[{author:'user',text:'Existing task'}]}),
    save() { throw new Error('Disk full'); }
  });
  await team.check();
  const before = structuredClone(team.state);
  assert.throws(()=>team.resume(before.historyConsent),/Disk full/);
  assert.throws(()=>team.send('Another task',before.historyConsent),/Disk full/);
  assert.deepEqual(team.state,before);
  assert.equal(calls.length,0);
});

test('a failed progress save pauses before the next provider without blaming it', async () => {
  const {team,calls,reply} = fixture();
  await team.check();
  team.send('Question');
  team.store.save = () => { throw new Error('Disk full'); };
  await reply('Opening');
  await team.finished;
  assert.equal(calls.length,1);
  assert.equal(team.state.paused.next,1);
  assert.equal(team.state.agents.gemini.ready,true);
  assert.match(team.state.error,/save/);
});

test('storage rejects malformed and oversized records and ignores predictable temp files', t => {
  const path = savedChat(t);
  const store = fileStore(path);
  writeFileSync(path + '.tmp','unrelated');
  store.save({host:'codex',messages:[]});
  assert.equal(readFileSync(path + '.tmp','utf8'),'unrelated');
  for (const entry of [{author:'codex',phase:'final',text:'No request'},{author:'user',text:23},
    {author:'unknown',text:'Unknown'},{author:'user',text:'a'.repeat(6001)}]) {
    writeFileSync(path,JSON.stringify({host:'codex',messages:[entry]}));
    assert.throws(()=>store.load());
  }
  writeFileSync(path,' '.repeat(8*1024*1024) + '{"host":"codex","messages":[]}');
  assert.throws(()=>store.load());
});

test('a second link to saved history blocks both loading and replacing it', t => {
  const path = savedChat(t);
  const store = fileStore(path);
  const data = {host:'codex',messages:[]};
  store.save(data);
  try { linkSync(path,path + '.tmp'); } catch (err) {
    if (!['EPERM','ENOTSUP','EACCES'].includes(err.code)) throw err;
    t.skip('Hard links unavailable in the scratch directory.');
    return;
  }
  assert.throws(()=>store.load(),/regular file/);
  assert.throws(()=>store.save(data),/regular file/);
});

test('room limit preserves the chat and never starts a turn without space to finish', async () => {
  const messages = Array.from({length:4092},()=>({author:'user',text:'q'}));
  const {team,calls} = fixture({load:()=>({host:'codex',messages}),save() {}});
  await team.check();
  const consent = team.state.historyConsent;
  assert.throws(()=>team.send('Next',consent),/New chat/);
  assert.throws(()=>team.resume(consent),/New chat/);
  assert.equal(team.state.messages.length,4092);
  assert.equal(calls.length,0);
  team.clear();
  assert.equal(team.state.messages.length,0);
});

test('the room limit covers escaped JSON bytes as well as message count', async () => {
  const messages = Array.from({length:22},()=>[
    {author:'user',text:'q'}, {author:'codex',phase:'lead',text:'\u0001'.repeat(60000)}
  ]).flat();
  const {team,calls} = fixture({load:()=>({host:'codex',messages}),save() {}});
  await team.check();
  assert.throws(()=>team.send('Next',team.state.historyConsent),/New chat/);
  assert.equal(calls.length,0);
});

// Bind only to a unique ephemeral loopback port, never the user's running app.
async function transport(t, team) {
  const access = randomBytes(32).toString('base64url');
  const server = createServer(roomHandler(team,access));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    if (!['EACCES','EPERM','EADDRNOTAVAIL'].includes(error.code)) throw error;
    t.skip('Local loopback unavailable: ' + error.code);
    return;
  }
  t.after(() => new Promise(resolve => server.close(resolve)));
  const {port} = server.address();
  return (path, body, overrides = {}) => new Promise((resolve,reject) => {
    const headers = {'X-AgentSync':access};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (overrides['X-AgentSync'] === null) {
      delete headers['X-AgentSync'];
      delete overrides['X-AgentSync'];
    }
    const req = request({
      hostname:'127.0.0.1', port, path, method:body === undefined ? 'GET' : 'POST',
      headers:{...headers, ...overrides}, agent:false
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({
        status:res.statusCode, headers:res.headers, text, json:() => JSON.parse(text)
      }));
    });
    req.once('error', reject);
    req.setTimeout(3000, () => req.destroy(new Error('Loopback request timed out')));
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

test('HTTP send and resume require the current history confirmation', async t => {
  const {team,calls,reply} = fixture({
    load:()=>({host:'gemini',messages:[{author:'user',text:'Saved question'}]}),save() {}
  });
  const http = await transport(t,team);
  if (!http) return;
  await team.check();
  const old = (await http('/api/state')).json().historyConsent;
  await http('/api/check',{});
  await team.checked;
  for (const action of ['resume','send']) {
    for (const historyConsent of [undefined,old]) {
      assert.equal((await http('/api/'+action,{text:'Draft',historyConsent})).status,409);
    }
  }
  assert.equal(calls.length,0);
  const current = (await http('/api/state')).json().historyConsent;
  assert.equal((await http('/api/resume',{historyConsent:current})).status,200);
  assert.equal(calls[0].id,'gemini');
  team.stop();
  await reply('Ignored');
  await team.check();
  assert.equal((await http('/api/send',{text:'Draft',historyConsent:team.state.historyConsent})).status,200);
  assert.equal(calls.length,2);
  team.stop();
  await reply('Ignored');
});

test('local HTTP transport exposes progress, transfers host and stops an active exchange', async t => {
  const {team, calls, reply} = fixture();
  const http = await transport(t, team);
  if (!http) return;
  const page = await http('/');
  assert.equal(page.status, 200);
  assert.match(page.text, /AgentSync/);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  for (const asset of ['/style.css', '/app.js']) assert.equal((await http(asset)).status, 200);
  const start = await http('/api/state');
  assert.equal(start.headers['cache-control'], 'no-store');
  assert.equal(start.json().host, 'codex');
  const conditional = {'If-None-Match':start.headers.etag};
  assert.equal((await http('/api/state',undefined,conditional)).status,304);
  assert.equal((await http('/api/send', {text:'Not yet'})).status, 409);
  assert.equal((await http('/api/check', {})).status, 200);
  await team.checked;
  assert.equal((await http('/api/state',undefined,conditional)).status,200);
  const first = await http('/api/send', {text:'Plan'});
  assert.equal(first.json().active.agent, 'codex');
  assert.equal((await http('/api/clear', {})).status, 409);
  await reply('Proposal');
  const changed = (await http('/api/host', {host:'gemini'})).json();
  assert.equal(changed.host, 'gemini');
  assert.equal(changed.active.phase, 'reply');
  await reply('Checked');
  const active = (await http('/api/state')).json().active;
  assert.deepEqual(active, {agent:'gemini', phase:'final', turn:3});
  const stopped = (await http('/api/stop', {})).json();
  assert.equal(stopped.active, null);
  assert.equal(calls[2].signal.aborted, true);
  await reply('Late');
  await team.finished;
  assert.deepEqual((await http('/api/state')).json(), stopped);
  assert.deepEqual((await http('/api/clear', {})).json().messages, []);
});

test('local HTTP transport rejects untrusted origins, malformed writes and private files', async t => {
  const {team} = fixture();
  const http = await transport(t, team);
  if (!http) return;
  const change = {host:'gemini'};
  for (const override of [
    {Host:'other.invalid'}, {Origin:'https://other.invalid'}, {'Sec-Fetch-Site':'cross-site'},
    {'X-AgentSync':''}, {'Content-Type':'text/plain'}
  ]) {
    assert.equal((await http('/api/host', change, override)).status, 403);
  }
  assert.equal((await http('/api/state', undefined, {Origin:'null'})).status, 403);
  for (const credential of [null,'1',randomBytes(32).toString('base64url')]) {
    const absent = () => ({'X-AgentSync':credential});
    assert.equal((await http('/api/state',undefined,absent())).status,403);
    for (const action of ['send','resume','stop','host','clear','check']) {
      assert.equal((await http('/api/' + action,change,absent())).status,403);
    }
  }
  assert.equal((await http('/.local/chat.json')).status, 404);
  assert.equal((await http('/api/host', '{')).status, 400);
  for (const bad of ['null','[]','1']) assert.equal((await http('/api/clear',bad)).status,400);
  assert.equal((await http('/api/host', {host:'unknown'})).status, 409);
  assert.equal((await http('/api/send', {text:'a'.repeat(40001)})).status, 413);
  assert.equal((await http('/api/shutdown', {})).status, 404);
  assert.equal(team.state.host, 'codex');
});
