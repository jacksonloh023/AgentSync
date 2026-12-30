import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const windows = process.platform === 'win32';
const name = { codex: 'Codex', gemini: 'Gemini' };
const winRoot = process.env.SystemRoot || 'C:\\Windows';
const systemDirs = windows ? [join(winRoot, 'System32'), winRoot] :
  ['/usr/local/bin','/usr/bin','/bin','/opt/homebrew/bin'];

// No shell, no inherited API variables, proxy credentials, endpoint overrides,
// provider selectors or parent Codex session. Official clients own authentication.
export function childEnv(source = process.env) {
  const keys = ['HOME','USER','LOGNAME','USERPROFILE','HOMEDRIVE','HOMEPATH',
    'USERNAME','USERDOMAIN','APPDATA','LOCALAPPDATA','PROGRAMDATA','PROGRAMFILES',
    'PROGRAMFILES(X86)','SYSTEMROOT','WINDIR','TEMP','TMP',
    'TMPDIR','LANG','LC_ALL','SYSTEMDRIVE','XDG_RUNTIME_DIR'];
  return { ...Object.fromEntries(Object.entries(source).filter(([key]) =>
    keys.includes(key.toUpperCase()))), PATH: systemDirs.join(delimiter), NO_COLOR: '1' };
}

function binary(id) {
  const file = (id === 'codex' ? 'codex' : 'agy') + (windows ? '.exe' : '');
  // Never search the caller's PATH, which may include a project's node_modules/.bin.
  const local = process.env.LOCALAPPDATA;
  const dirs = windows ? [] : [join(homedir(), '.local/bin'), ...systemDirs];
  if (windows && /^[a-z]:[\\/]/i.test(local))
    dirs.push(join(local, id === 'codex' ? 'Programs/OpenAI/Codex/bin' : 'agy/bin'));
  const exe = dirs.map(dir => join(dir, file)).find(p => existsSync(p));
  if (!exe) throw new Error('Install the official ' + (id === 'codex' ? 'Codex' : 'Antigravity (agy)') + ' CLI and restart AgentSync.');
  return exe;
}

async function invoke(id, args, input = '', signal, timeout = 150000) {
  signal?.throwIfAborted();
  const exe = binary(id);
  const cwd = mkdtempSync(join(tmpdir(), 'agentsync-turn-'));
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(exe, args, { cwd, env: childEnv(), windowsHide: true,
        stdio: ['pipe','pipe','pipe'], shell: false });
      const output = { out: '', err: '' };
      let failure;
      function terminate(reason) {
        failure ??= reason;
        child.kill('SIGKILL');
      }
      const cancel = () => terminate(new Error('Stopped.'));
      const timer = setTimeout(() => terminate(new Error(name[id] + (input ? ' reply' : ' account check') + ' timed out. No automatic retries.')), timeout);
      signal?.addEventListener('abort', cancel, { once: true });
      child.once('error', () => { failure = new Error('Cannot launch the official ' + name[id] + ' client.'); });
      for (const [stream, key] of [[child.stdout, 'out'], [child.stderr, 'err']]) {
        stream.setEncoding('utf8');
        stream.on('data', chunk => {
          if (failure) return;
          output[key] += chunk;
          if (output[key].length > 8000000) terminate(new Error('Client output exceeded the local safety limit.'));
        });
      }
      child.stdin.on('error', () => {}); // A client can exit early on a sign-in error.
      child.once('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (failure) return reject(failure);
        resolve({ code, out: stripVTControlCharacters(output.out), err: stripVTControlCharacters(output.err) });
      });
      child.stdin.end(input, 'utf8');
    });
  } finally {
    try { rmdirSync(cwd); } catch { /* Never recursively delete files. */ }
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function checkGoogleSettings(home = homedir()) {
  for (const file of ['config/config.json','antigravity-cli/settings.json']) {
    const path = join(home, '.gemini', file);
    let config;
    try { config = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); }
    catch (e) {
      if (e.code === 'ENOENT') continue;
      throw new Error('Cannot verify Antigravity billing settings in ' + file + '. Connection blocked.');
    }
    if (!isRecord(config) || [config.userSettings, config.settings].some(v => v !== undefined && !isRecord(v)))
      throw new Error('Cannot verify Antigravity settings in ' + file + '. Connection blocked.');
    for (const settings of [config, config.userSettings, config.settings]) {
      const gcp = settings?.gcp;
      if (settings?.modelProvider || settings?.enableAdc || (gcp != null && (!isRecord(gcp) || Object.keys(gcp).length))) {
        throw new Error('Custom API or Google Cloud configuration detected. Use a personal Google sign-in in Antigravity.');
      }
    }
  }
}

export function chooseGemini(text) {
  // Use a model listed by this account. Never choose a generic auto router.
  const candidates = [];
  for (const line of text.split(/\r?\n/)) {
    if (/orchestrat|image|preview-only|unavailable|custom|gemini-auto\b|https?:|disabled/i.test(line) ||
        cloudMode.test(words(line))) continue;
    // Modern agy prints an ID, a tab and a human label. Prefer the ID.
    const id = line.trim().match(/^(gemini-[a-z0-9][a-z0-9.-]*)(?:\s|$)/)?.[1];
    if (id) { candidates.push(id); continue; }
    const item = line.match(/\bGemini[ -]\d+(?:\.\d+)*(?:[ -](?:Flash(?:[ -]Lite)?|Pro|Lite|Fast|Thinking))?(?:[ -](?:\((?:Low|Medium|High|Minimal|Thinking|Max)\)|Low|Medium|High|Minimal|Max))?(?![\w.-])/i)?.[0];
    if (item && /flash|pro|lite/i.test(item)) candidates.push(item);
  }
  const score = v => (/flash/i.test(v) ? 10 : 0) + (/low|minimal/i.test(v) ? 2 : /medium/i.test(v) ? 1 : 0);
  return candidates.sort((a,b) => score(b) - score(a))[0];
}

function failure(id, info) {
  const who = name[id];
  if (/billing|permission_denied|API key mode|paid tier/i.test(info))
    return new Error(who + ' blocked this request. Verify the personal subscription in the official client and leave Cloud billing disabled.');
  if (/quota|limit reached|usage limit|rate.limit|resource.exhausted|overage|insufficient.credit|429\b/i.test(info))
    return new Error(who + ' reported a usage limit. Wait for your plan to reset. No paid fallback.');
  if (/sign in|login|log in|unauthenticated|authenticate|not logged/i.test(info))
    return new Error(id === 'gemini' ? 'Sign in with a personal Google account using agy login, then check again.' :
      'Run codex login and choose Sign in with ChatGPT. API key mode is blocked.');
  if (/access is denied|permission denied|EPERM|EACCES/i.test(info))
    return new Error(who + ' cannot access its local settings. Start AgentSync in your own Windows session.');
  if (/flag provided but not defined|invalid.*settings|unknown (field|flag|option)|unrecognized (argument|option)|unexpected argument/i.test(info))
    return new Error(who + ' did not accept the protected CLI options. Update the official client and retry.');
  if (/timed out|network|connection|unreachable|unable to resolve|socket|ENOTFOUND/i.test(info))
    return new Error(who + ' could not connect. Check your network and try again.');
  return new Error(who + ' did not complete the request. Check the official CLI and plan status. No paid fallback.');
}

// Compare parsed keys and values, including camelCase and snake_case mode names.
const words = text => text.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[\s_-]+/g, ' ').trim();
const cloudMode = /\b(?:cloud|enterprise|gcp|api|project|workspace|vertex|adc|pay as you go)\b|googlecloud|apikey/i;
const authFailure = /\b(?:error|failed|denied|unauthenticated|unauthorized|please sign in|not (?:logged|signed) in)\b/i;

export function verifyGoogleLogin({code,out,err}) {
  const status = (out + '\n' + err).trim();
  if (cloudMode.test(words(status))) {
    throw new Error('Google Cloud or API profile blocked. Select your personal plan in Antigravity under Settings → Account → Manage, then check again.');
  }
  if (/unknown (flag|command)|not defined|unrecognized option/i.test(status))
    throw new Error('Update Antigravity CLI to 1.6.6 or newer so AgentSync can verify personal sign-in.');
  if (code !== 0) throw failure('gemini',status);
  const match = status.match(/^Signed in as ([^()\r\n]+) \(Google OAuth\)\.?$/i);
  if (!match?.[1].trim())
    throw new Error('Cannot verify a personal Google sign-in. Check agy login --status. No prompt sent.');
  return match[1];
}

function verifyGoogleUsage({code,out,err}) {
  const blocked = new Error('Gemini subscription quota could not be verified. Check agy usage and select a personal plan.');
  if (code !== 0 || cloudMode.test(words(err)) || authFailure.test(words(err))) throw blocked;
  let usage;
  try { usage = JSON.parse(out); } catch { throw blocked; }
  if (!isRecord(usage)) throw blocked;

  // A diagnostic mentioning a limit is not a quota label. Inspect the entire
  // response for conflicting modes even after finding a valid label.
  let found = false;
  function inspect(field, value, depth) {
    const populated = Array.isArray(value) ? value.length > 0 : Boolean(value);
    if (depth > 32 || cloudMode.test(field) ||
        (populated && /\b(errors?|warnings?|diagnostics?)\b/i.test(field)) ||
        (value === false && /^(ok|success)$/i.test(field))) throw blocked;
    if (Array.isArray(value)) {
      for (const item of value) inspect(field, item, depth + 1);
    } else if (isRecord(value)) {
      for (const [key,item] of Object.entries(value)) inspect(words(key), item, depth + 1);
    } else if (typeof value === 'string') {
      const label = words(value);
      if (cloudMode.test(label) || authFailure.test(label)) throw blocked;
      if (/^(?:quotas?|limits?|usage|(?:quota |limit |usage |display )?(?:name|label|title|type))$/i.test(field) &&
          /^(?:weekly limit|individual quota|weekly quota)$/i.test(label)) found = true;
    }
  }
  inspect('', usage, 0);
  if (!found) throw blocked;
}

// Keep the profile binding in process memory only. The browser and transcript
// receive the model ID, never the signed-in account or OAuth credentials.
let verified;
export async function probe(id, signal, run = invoke, home = homedir()) {
  if (id === 'codex') {
    const {code, out, err} = await run(id, ['login','status'], '', signal, 25000);
    const status = (out + '\n' + err).trim();
    if (code !== 0 || !/^Logged in using ChatGPT$/i.test(status)) {
      throw failure(id, 'login');
    }
    return {ready:true, detail:'ChatGPT sign-in'};
  }
  if (id !== 'gemini') throw new Error('Unsupported client.');
  if (run === invoke) verified = undefined;
  checkGoogleSettings(home);
  const profile = verifyGoogleLogin(await run(id,['login','--status'],'',signal,45000));
  verifyGoogleUsage(await run(id,['usage','--json'],'',signal,65000));
  const {code,out,err} = await run(id, ['models'], '', signal, 65000);
  if (code !== 0 || authFailure.test(words(out + '\n' + err)) || cloudMode.test(words(err)))
    throw new Error('Model discovery failed. ' + failure(id,out + err).message);
  const model = chooseGemini(out + '\n' + err);
  if (!model) throw new Error('No supported Gemini model was listed. Check agy models and your Google sign-in.');
  if (run === invoke) verified = {profile, model};
  return {ready:true, detail:model};
}

export function request(id, prompt, model) {
  if (id === 'codex') return {
    args:['exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--sandbox','read-only',
      '-c','forced_login_method="chatgpt"','-c','model_provider="openai"',
      '-c','features.shell_tool=false','-c','web_search="disabled"',
      '-c','features.apps=false','-c','model_reasoning_effort="low"','--json','-'],
    input:prompt
  };
  if (id !== 'gemini' || !model || chooseGemini(model) !== model) throw new Error('Expected a verified Gemini model.');
  const settings = {
    useG1Credits:false, toolPermission:'strict', allowNonWorkspaceAccess:false,
    permissions:{ allow:[], ask:[], deny:['read_file(*)','write_file(*)','command(*)','read_url(*)','execute_url(*)','mcp(*)'] }
  };
  return {
    args:['--no-server','--model',model,'--disable-slash-commands','--settings',JSON.stringify(settings),
      '--input-format','stream-json','--output-format','stream-json','--print-timeout','120s'],
    input:JSON.stringify({event:'user',message:{content:prompt}}) + '\n'
  };
}

export function readReply(id,{code,out,err}) {
  const failed = () => failure(id, err + '\n' + out);
  if (code !== 0 || (id !== 'codex' && id !== 'gemini')) throw failed();
  let text, completed = false;
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { throw failed(); }
    const kind = id === 'codex' ? e?.type : e?.event;
    // One turn must have exactly one final success, with no conflicting errors.
    if (completed || typeof kind !== 'string' || !kind.trim() || e.error || e.item?.error || e.result?.error ||
        [e.type, e.event, e.status, e.item?.type, e.item?.status, e.result?.status].some(v =>
          typeof v === 'string' && /(?:^|[._-])(?:error|failed|failure|cancelled|canceled)$/i.test(v))) throw failed();
    if (id === 'codex') {
      if (kind === 'item.completed') {
        if (typeof e.item?.type !== 'string') throw failed();
        if (e.item.type === 'agent_message') text = e.item.text;
      }
      if (kind === 'turn.completed') completed = true;
    } else if (kind === 'result') {
      if (e.result?.status !== 'SUCCESS') throw failed();
      text = e.result.response;
      completed = true;
    }
  }
  if (!completed || typeof text !== 'string' || !text.trim()) throw failed();
  return text.trim();
}

export async function chat(id,prompt,signal) {
  let model;
  if (id === 'gemini') {
    if (!verified) await probe(id,signal);
    checkGoogleSettings();
    const profile = verifyGoogleLogin(await invoke(id,['login','--status'],'',signal,45000));
    if (verified?.profile !== profile) throw new Error('Google account changed. Recheck connections before sharing this conversation.');
    model = verified.model;
  } else await probe(id,signal);
  const {args,input} = request(id,prompt,model);
  return readReply(id, await invoke(id,args,input,signal));
}
