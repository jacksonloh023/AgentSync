import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { childEnv, checkGoogleSettings, chooseGemini, probe, readReply, request, verifyGoogleLogin } from '../providers.mjs';

const ok = out => ({code:0,out,err:''});
const personal = ok('Signed in as example@example.com (Google OAuth).\n');
const cloud = ok('Signed in as example@example.com (Google Cloud / Enterprise, project: example).');

test('only basic OS variables are passed to the CLI', () => {
  const project = join(process.cwd(), 'node_modules', '.bin');
  const env = childEnv({PATH:project,Path:'.',PATHEXT:'.cmd',COMSPEC:'local',USERPROFILE:'home',GEMINI_API_KEY:'mock',
    AGY_ADC_AUTH:'true',OPENAI_API_KEY:'mock',CODEX_API_KEY:'mock',OPENAI_BASE_URL:'mock',
    CODEX_HOME:'other',GOOGLE_APPLICATION_CREDENTIALS:'mock',GOOGLE_CLOUD_PROJECT:'mock',
    CODEX_ACCESS_TOKEN:'mock',NODE_OPTIONS:'mock',GOOGLE_API_KEY:'mock',GOOGLE_GEMINI_BASE_URL:'mock'});
  assert.deepEqual(env, {PATH:env.PATH,USERPROFILE:'home',NO_COLOR:'1'});
  assert.ok(env.PATH.split(delimiter).every(isAbsolute));
  assert.ok(!env.PATH.includes(project));
});

test('Codex must report ChatGPT sign-in, not just an exit code of zero', async () => {
  await assert.rejects(probe('codex',null,async()=>ok('Logged in using an API key')), /ChatGPT/);
  await assert.rejects(probe('codex',null,async()=>ok('Signed in')), /ChatGPT/);
  assert.equal((await probe('codex',null,async()=>ok('Logged in using ChatGPT\n'))).ready,true);
  const status = 'Logged in using ChatGPT';
  assert.equal((await probe('codex',null,async()=>({...ok(''),err:status}))).ready,true);
  for (const err of [status,'Not logged in','API key mode']) {
    await assert.rejects(probe('codex',null,async()=>({...ok(status),err})), /ChatGPT/);
  }
});

test('Google Cloud, api, unknown and unsigned profiles fail closed',() => {
  for (const result of [cloud,ok('API key'),ok('Unknown'),ok(''),{...personal,code:1}]) {
    assert.throws(()=>verifyGoogleLogin(result));
  }
  assert.doesNotThrow(()=>verifyGoogleLogin(personal));
  assert.equal(verifyGoogleLogin({...ok(''),err:personal.out}), 'example@example.com');
  for (const err of ['Not signed in','Signed in as other@example.com (Google OAuth).','Vertex AI']) {
    assert.throws(()=>verifyGoogleLogin({...personal,err}));
  }
  assert.throws(()=>verifyGoogleLogin(ok('Signed in as   (Google OAuth).')));
});

test('custom model and cloud settings are blocked even without environment keys',t => {
  const home = mkdtempSync(join(tmpdir(),'agentsync-env-'));
  const dir = join(home,'.gemini','config');
  const file = join(dir,'config.json');
  mkdirSync(dir,{recursive:true});
  t.after(()=>{unlinkSync(file);rmdirSync(dir);rmdirSync(join(home,'.gemini'));rmdirSync(home);});
  for (const contents of ['{"userSettings":{"enableAdc":true}}','{"gcp":{"project":"test"}}','{"modelProvider":"gemini"}',
    '{','null','[]','{"settings":"invalid"}','{"gcp":true}']) {
    writeFileSync(file,contents);
    assert.throws(()=>checkGoogleSettings(home));
  }
});

test('Gemini checks profile before discovering models and requires subscription quota evidence',async t => {
  const home = mkdtempSync(join(tmpdir(),'agentsync-personal-'));
  t.after(()=>rmdirSync(home));
  const list = ok('gemini-helium-high\tGemini Helium (High)\ngemini-helium-low\tGemini Helium (Low)');
  const mock = (...steps)=>async()=>steps.shift();
  await assert.rejects(probe('gemini',null,mock(cloud),home), /Google Cloud/);
  const valid = ok('{"quota":"weekly limit"}');
  for (const usage of [ok(''),ok('weekly limit'),ok('{"quota":"weekly limit"'),ok('["weekly quota"]'),
    ok('{"warning":"weekly limit"}'),ok('{"error":{"label":"weekly quota"}}'),
    ok('{"message":"individual quota"}'),ok('{"quota":"no weekly limit available"}'),
    ok('{"quota":"weekly quota","error":"unknown"}'),ok('{"quota":"weekly quota","auth":"Google Cloud"}'),
    ok('{"quota":"weekly quota","auth":"api_key"}'),ok('{"quota":"weekly quota","gcpProject":"test"}'),
    ok('{"quota":"weekly quota","success":false}'),ok('{"quota":"weekly quota","status":"not signed in"}'),
    {...valid,err:'pay-as-you-go'}, {...valid,code:1}]) {
    await assert.rejects(probe('gemini',null,mock(personal,usage),home), /quota/);
  }
  await assert.rejects(probe('gemini',null,mock(personal,valid,{...list,err:'API key mode'}),home), /discovery/);
  for (const usage of [valid,ok('{"quotas":[{"displayName":"Individual quota"}],"warnings":[]}')]) {
    assert.equal((await probe('gemini',null,mock(personal,usage,list),home)).detail,'gemini-helium-low');
  }
});

test('agent requests are text only, use stdin, and block alternate billing paths',()=>{
  const text = 'Quotes " and a newline\n$(echo example)';
  const c = request('codex',text);
  assert.ok(c.args.includes('forced_login_method="chatgpt"'));
  assert.ok(c.args.includes('--ignore-user-config'));
  assert.ok(c.args.includes('read-only'));
  assert.equal(c.input,text);
  assert.equal(chooseGemini('auto\nClaude\ngemini-auto\ngemini-api://example\ngemini-4-orchestrator\ngemini-vertex'),undefined);
  assert.throws(()=>request('gemini',text,'auto'));
  const g = request('gemini',text,'gemini-4-hydrogen-low');
  const settings = JSON.parse(g.args[g.args.indexOf('--settings')+1]);
  assert.equal(settings.useG1Credits,false);
  assert.equal(settings.toolPermission,'strict');
  assert.ok(settings.permissions.deny.includes('mcp(*)'));
  assert.equal(JSON.parse(g.input).message.content,text);
  assert.ok(!g.args.join(' ').includes(text));
});

test('only completed public responses are returned, failures do not expose diagnostics',()=>{
  const lines = (...events)=>ok(events.map(e=>JSON.stringify(e)).join('\n'));
  const partial = {type:'item.completed',item:{type:'agent_message',text:'message'}};
  assert.equal(readReply('codex',lines(partial,{type:'turn.completed'})),'message');
  assert.throws(()=>readReply('codex',lines(partial,{type:'turn.failed'})));
  assert.equal(readReply('gemini',lines({event:'result',result:{status:'SUCCESS',response:'done'}})),'done');
  assert.throws(()=>readReply('gemini',{code:1,out:'',err:'PERMISSION_DENIED: enable billing on project private-name'}),
    e=>e.message.includes('billing') && !e.message.includes('private-name'));
});

test('a clean CLI exit still requires a completed turn with a usable answer', () => {
  const reply = (id, ...events) => readReply(id, ok(events.map(e => JSON.stringify(e)).join('\n')));
  const message = text => ({type:'item.completed', item:{type:'agent_message', text}});
  const done = {type:'turn.completed'};
  const success = response => ({event:'result', result:{status:'SUCCESS', response}});
  const incomplete = /did not complete the request/;

  // A completed message can arrive before the client finishes the turn.
  assert.throws(() => reply('codex', message('draft')), incomplete);
  assert.throws(() => reply('codex', done), incomplete);
  for (const answer of [undefined, null, 42, '', ' \t\n']) {
    assert.throws(() => reply('codex', message(answer), done), incomplete);
    assert.throws(() => reply('gemini', success(answer)), incomplete);
  }
  assert.equal(reply('codex', message(' done '), done), 'done');
  assert.equal(reply('gemini', success(' done ')), 'done');
});

test('mixed failures, duplicate success and malformed reply streams fail closed',()=>{
  const message = {type:'item.completed',item:{type:'agent_message',text:'draft'}};
  const done = {type:'turn.completed'};
  const result = {event:'result',result:{status:'SUCCESS',response:'done'}};
  for (const [id,events] of [
    ['codex',[message,{type:'turn.failed'},done]], ['codex',[message,{type:'error'},done]],
    ['codex',[message,done,done]], ['codex',[done,message]], ['codex',[message,result,done]],
    ['gemini',[{event:'result',result:{status:'FAILED'}},result]],
    ['gemini',[{event:'error'},result]], ['gemini',[result,result]],
    ['gemini',[{...result,error:'bad'}]], ['gemini',[result,done]]
  ]) {
    assert.throws(()=>readReply(id,ok(events.map(e=>JSON.stringify(e)).join('\n'))));
  }
  for (const line of ['null','[]','{bad','not an event']) {
    assert.throws(()=>readReply('gemini',ok(line + '\n' + JSON.stringify(result))));
  }
});
