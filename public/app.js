'use strict';

function launchSession() {
  const fragment = location.hash.slice(1);
  if (location.hash) history.replaceState(null,'',location.pathname);
  const fresh = /^[A-Za-z0-9_-]{43}$/.test(fragment) ? fragment : '';
  try {
    if (fresh) sessionStorage.setItem('agentsync-launch',fresh);
    return fresh || sessionStorage.getItem('agentsync-launch');
  } catch { return fresh; }
}
let session = launchSession();
let stateTag = '';

const $ = id => document.getElementById(id);
const names = { codex: 'Codex', gemini: 'Gemini' };
const phases = { lead: 'Opening', reply: 'Review', final: 'Final answer' };
const title = { details: 'Agent connections', guide: 'How it works', confirm: 'Start a new chat?' };
const thread = $('thread');
const draft = $('text');
const clock = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
let state = null;
let pending = '';
let polling = false;
let revision = 0;
let networkIssue = !session;
let apiError = '';
let dismissed = '';
let rendered = [];

// A different program can take the port after shutdown. Require a fresh launch
// instead of sending the old credential to a replacement listener.
function lockRoom() {
  session = null;
  networkIssue = true;
  state = null;
  stateTag = '';
  try { sessionStorage.removeItem('agentsync-launch'); } catch { /* Storage disabled. */ }
  if ($('dialog').open) $('dialog').close();
  $('agents-info').replaceChildren();
  delete $('agents-info').dataset.rendered;
  $('live').textContent = '';
  transcript([]);
}

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function icon(name, className = 'icon') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#' + name);
  svg.append(use);
  return svg;
}

function copyButton(value, label = 'Copy message') {
  const btn = node('button', 'copy square');
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.append(icon('copy'));
  btn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      btn.classList.add('copied');
      btn.replaceChildren(icon('done'));
      $('live').textContent = 'Copied';
      setTimeout(() => {
        btn.classList.remove('copied');
        btn.replaceChildren(icon('copy'));
        $('live').textContent = '';
      }, 1500);
    } catch {
      apiError = 'Clipboard access is unavailable. Select the text and copy it manually.';
      dismissed = '';
      refreshUI();
    }
  };
  return btn;
}

// Treat every character of the transcript as text, including HTML and URLs.
function inline(el, text) {
  const tokens = text.split(/(\x60[^\x60]+\x60|\*\*[^*]+\*\*)/g);
  for (let i = 0; i < tokens.length; i++) {
    const part = tokens[i];
    if (i % 2 === 0) el.append(part);
    else if (part.startsWith('**')) el.append(node('strong', '', part.slice(2, -2)));
    else el.append(node('code', '', part.slice(1, -1)));
  }
}

function format(el, text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let blank = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { blank = true; continue; }
    const fence = line.match(/^\s*\x60{3,}([^\x60]*)$/);
    if (fence) {
      const start = ++i;
      while (i < lines.length && !/^\s*\x60{3,}\s*$/.test(lines[i])) i++;
      const code = lines.slice(start, i).join('\n');
      const section = node('div', 'code');
      const bar = node('div', 'code-title', fence[1].trim().slice(0, 45) || 'Code');
      bar.append(copyButton(code, 'Copy code'));
      const pre = node('pre');
      pre.append(node('code', '', code));
      section.append(bar, pre);
      el.append(section);
    } else {
      const heading = /^#{1,6}\s+/.test(line);
      const bullet = /^\s*[-*]\s+/.test(line);
      const lineNode = node(heading ? 'h3' : 'div', (bullet ? 'bullet ' : '') + (blank ? 'spaced' : ''));
      inline(lineNode, line.replace(/^#{1,6}\s+/, '').replace(/^\s*[-*]\s+/, '• '));
      el.append(lineNode);
    }
    blank = false;
  }
}

function messageView(m) {
  const text = String(m.text || '');
  if (m.author === 'system') return node('p', 'message system', text);
  const user = m.author === 'user';
  const article = node('article', 'message ' + (user ? 'user' : 'bot'));
  article.setAttribute('aria-label', user ? 'You' : names[m.author]);
  const meta = node('div', 'meta');
  const body = node('div', 'body');
  if (user) body.textContent = text;
  else {
    meta.append(icon(m.author === 'codex' ? 'codex' : 'gemini', 'avatar'), node('strong', '', names[m.author]));
    if (phases[m.phase]) meta.append(node('span', 'phase ' + m.phase, phases[m.phase]));
    format(body, text);
  }
  const date = new Date(m.time);
  if (Number.isFinite(date.valueOf())) {
    const time = node('time', '', clock.format(date));
    time.dateTime = date.toISOString();
    time.title = date.toLocaleString();
    meta.append(time);
  }
  meta.append(copyButton(text));
  if (user) article.append(body, meta);
  else article.append(meta, body);
  return article;
}

function nearBottom() {
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 65;
}
function showJump() {
  $('jump').hidden = !rendered.length || nearBottom();
}
function goLatest() {
  thread.scrollTop = thread.scrollHeight;
  showJump();
}
function transcript(messages) {
  const log = $('messages');
  let same = 0;
  while (same < rendered.length && same < messages.length) {
    const a = rendered[same], b = messages[same];
    if (a.id !== b.id || a.text !== b.text || a.phase !== b.phase) break;
    same++;
  }
  if (same === rendered.length && same === messages.length) return;
  const follow = !same || nearBottom() || messages.at(-1)?.author === 'user';
  while (log.childElementCount > same) log.lastChild.remove();
  const added = document.createDocumentFragment();
  for (let i = same; i < messages.length; i++) added.append(messageView(messages[i]));
  $('welcome').hidden = messages.length !== 0;
  log.append(added);
  rendered = messages;
  if (follow) requestAnimationFrame(goLatest);
  else showJump();
}

function setStatus(el, status, text) {
  el.className = 'status ' + status;
  if (el.textContent !== text) el.textContent = text;
}
function ready() {
  return Boolean(!networkIssue && state?.agents.codex.ready && state?.agents.gemini.ready);
}
function needsSignIn(info) {
  return info && !info.ready && /\b(sign[ -]?in|login|logged out|signed out)\b/i.test(info.detail) &&
    !/custom API|billing settings|configuration detected/i.test(info.detail);
}
function composer() {
  $('send').disabled = !ready() || !!state?.active || !!pending || state?.checking || !draft.value.trim();
  $('send').title = !ready() ? 'Both agents need to be ready' : 'Send (Enter)';
  $('counter').hidden = draft.value.length < 5400;
  $('counter').textContent = String(draft.maxLength - draft.value.length);
}
function resize() {
  draft.style.height = 'auto';
  draft.style.height = draft.scrollHeight + 'px';
  composer();
}
function connectionDetails() {
  if ($('details').hidden) return;
  const agents = $('agents-info');
  const key = JSON.stringify([networkIssue, state?.agents, state?.checking]);
  if (key === agents.dataset.rendered) return;
  agents.dataset.rendered = key;
  agents.replaceChildren();
  for (const id of Object.keys(names)) {
    const entry = node('div', 'agent');
    const row = node('div');
    const info = state?.agents[id];
    row.append(icon(id, 'avatar'), node('strong', '', names[id]), $('host-' + id).querySelector('.status').cloneNode(true));
    entry.append(row);
    if (info?.detail && !networkIssue) entry.append(node('p', '', info.detail));
    if (needsSignIn(info) && !networkIssue && !state.checking) {
      entry.append(node('p', '', id === 'gemini'
        ? 'Use “Sign in Gemini.cmd” in AgentSync or run agy login in a separate terminal. Choose a personal Google Account.'
        : 'In a separate terminal, use codex login and choose Sign in with ChatGPT.'));
    }
    agents.append(entry);
  }
  $('detail-note').textContent = networkIssue ? 'Reconnect to the local AgentSync server.' :
    'Each agent uses your plan allowance. No API keys are needed. After signing in, check again.';
}

function refreshUI() {
  const active = state?.active;
  const checking = state?.checking || pending === 'check' || (!state && !networkIssue);
  const host = state?.host || 'codex';
  const peer = host === 'codex' ? 'gemini' : 'codex';
  const unavailable = [];
  for (const id of Object.keys(names)) {
    const choice = $('host-' + id);
    const agentReady = state?.agents[id].ready;
    choice.disabled = !state || !!pending || networkIssue;
    choice.setAttribute('aria-pressed', String(host === id));
    choice.title = id === host ? names[id] + ' is hosting' : 'Make ' + names[id] + ' the host';
    const status = choice.querySelector('.status');
    if (networkIssue) setStatus(status, '', 'Offline');
    else if (checking) setStatus(status, 'pending', 'Checking');
    else if (agentReady) setStatus(status, 'ready', 'Ready');
    else {
      setStatus(status, 'issue', 'Needs setup');
      unavailable.push(names[id]);
    }
  }
  const summary = $('connections').querySelector('.status');
  if (networkIssue) setStatus(summary, 'issue', 'Disconnected');
  else if (checking) setStatus(summary, 'pending', 'Checking agents');
  else if (ready()) setStatus(summary, 'ready', '2 agents ready');
  else setStatus(summary, 'issue', 'Setup needed');
  const sequence = names[host] + ' leads, ' + names[peer] + ' reviews, and ' + names[host] + ' wraps up.';
  if ($('sequence').textContent !== sequence) {
    $('sequence').textContent = sequence;
    $('first-logo').setAttribute('href', '#' + host);
    $('second-logo').setAttribute('href', '#' + peer);
    $('host-logo').setAttribute('href', '#' + host);
  }
  $('send').hidden = !!active;
  $('stop').hidden = !active;
  $('stop').disabled = !!pending || networkIssue;
  $('new').disabled = !!active || !state || !!pending || networkIssue;
  $('new').title = active ? 'Stop the exchange before starting a new chat' : 'Start a new chat';
  $('clear').disabled = $('new').disabled;
  $('check').disabled = !session || !!pending || checking || !!active;
  $('check').querySelector('span').textContent = checking ? 'Checking…' : active ? 'Check after this exchange' : 'Check again';
  $('activity').querySelector('.pulse').hidden = !active || networkIssue;
  $('activity').querySelector('.host-icon').hidden = !!active || networkIssue;
  const activity = networkIssue ? 'Waiting for server' : active ?
    'Turn ' + active.turn + '/3 · ' + names[active.agent] + ' · ' + phases[active.phase] : names[host] + ' is hosting';
  if ($('activity-text').textContent !== activity) $('activity-text').textContent = activity;
  const setup = unavailable.length > 0;
  const firstIssue = unavailable.length === 1 ? state.agents[unavailable[0].toLowerCase()] : null;
  let setupText = '';
  if (setup) {
    setupText = firstIssue?.detail || 'Connect ' + unavailable.join(' and ') + ' to start a chat.';
    if (needsSignIn(firstIssue) && unavailable[0] === 'Gemini') {
      setupText = 'To connect Gemini, open “Sign in Gemini.cmd” in the AgentSync folder.';
    }
  }
  const paused = state?.paused && ready() && !checking && !active;
  $('resume').hidden = !paused;
  $('resume').disabled = !!pending;
  const issues = !session ? 'Open the private “Open AgentSync.html” file shown in the server window. If the server is stopped, run Start AgentSync.cmd.' :
    apiError || state?.error || setupText || (paused ? 'Paused before turn ' + (state.paused.next + 1) + ' of 3. Continue or send a new message.' : '');
  if ($('notice-text').textContent !== issues) $('notice-text').textContent = issues;
  $('notice').hidden = !issues || (dismissed === issues && !setup && !networkIssue);
  $('notice-detail').hidden = !setup;
  $('recheck').hidden = !setup;
  $('recheck').disabled = $('check').disabled;
  $('dismiss').hidden = setup || networkIssue || !!paused;
  if (!issues) dismissed = '';
  connectionDetails();
  composer();
  if (state) transcript(state.messages);
  const tabTitle = active ? names[active.agent] + ' is working · AgentSync' : 'AgentSync · Team chat';
  if (document.title !== tabTitle) document.title = tabTitle;
}

async function request(action, payload) {
  const headers = { 'X-AgentSync': session };
  if (action) headers['Content-Type'] = 'application/json';
  else if (stateTag) headers['If-None-Match'] = stateTag;
  const options = action ? {
    method: 'POST',
    body: JSON.stringify(payload || {})
  } : {};
  const response = await fetch('/api/' + (action || 'state'), {
    ...options, headers, cache: 'no-store', mode: 'same-origin', redirect: 'error',
    signal: AbortSignal.timeout(action ? 45000 : 6500)
  });
  if (response.status === 304 && !action) return null;
  if (response.status === 403) throw new Error('Launch session expired.');
  const data = await response.json();
  if (!response.ok) {
    const err = new Error(data.error || 'Operation failed. Please try again.');
    err.api = true;
    throw err;
  }
  return {data, tag:response.headers.get('ETag') || ''};
}

async function poll() {
  if (!session || polling || pending) return;
  polling = true;
  const current = revision;
  try {
    const next = await request();
    if (revision !== current) return;
    if (next) {
      state = next.data;
      stateTag = next.tag;
    }
    networkIssue = false;
  } catch {
    if (revision === current) lockRoom();
  } finally {
    polling = false;
    if (revision === current) refreshUI();
  }
}

async function post(action, payload) {
  if (!session || pending) return false;
  if ((action === 'send' || action === 'resume') && state?.historyConsent) {
    if (!window.confirm('Share recent messages from this chat with the currently signed-in Codex and Gemini accounts? Cancel and choose New chat to start empty.')) return false;
    payload = {...payload, historyConsent:state.historyConsent};
  }
  revision++;
  pending = action;
  apiError = '';
  dismissed = '';
  refreshUI();
  try {
    state = (await request(action, payload)).data;
    stateTag = '';
    networkIssue = false;
    return true;
  } catch (err) {
    if (err.api) apiError = err.message;
    else lockRoom();
    if ($('dialog').open) $('dialog').close();
    return false;
  } finally {
    pending = '';
    refreshUI();
  }
}

function showDialog(section) {
  for (const id of Object.keys(title)) $(id).hidden = id !== section;
  $('dialog-title').textContent = title[section];
  refreshUI();
  $('dialog').showModal();
  if (section === 'confirm') $('cancel').focus();
}
$('dialog').onclose = () => { $('details').hidden = true; };
$('close-dialog').onclick = $('cancel').onclick = () => $('dialog').close();
$('help').onclick = () => showDialog('guide');
$('connections').onclick = $('notice-detail').onclick = () => showDialog('details');
$('check').onclick = $('recheck').onclick = () => post('check');
$('dismiss').onclick = () => { dismissed = $('notice-text').textContent; refreshUI(); };
$('new').onclick = () => {
  if (!state.messages.length && !draft.value && !state.error) draft.focus();
  else showDialog('confirm');
};
$('clear').onclick = async () => {
  if (await post('clear')) {
    $('dialog').close();
    draft.value = '';
    resize();
    draft.focus();
  }
};
for (const id of Object.keys(names)) {
  $('host-' + id).onclick = async () => {
    if (id !== state?.host && await post('host', { host: id })) {
      $('live').textContent = names[id] + ' is hosting. ' + (state.active ? 'The current turn will finish first.' : '');
    }
  };
}
for (const example of document.querySelectorAll('[data-example]')) {
  example.onclick = () => {
    if (!draft.value.trim()) draft.value = example.dataset.example;
    else draft.setRangeText(example.dataset.example, draft.selectionStart, draft.selectionEnd, 'end');
    draft.value = draft.value.slice(0, draft.maxLength);
    resize();
    draft.focus();
  };
}
draft.oninput = resize;
draft.onkeydown = e => {
  if (!e.isComposing && e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    if (!$('send').disabled) $('composer').requestSubmit();
  }
};
$('composer').onsubmit = async e => {
  e.preventDefault();
  if ($('send').disabled) return;
  const value = draft.value;
  if (await post('send', { text: value.trim() })) {
    if (draft.value === value) draft.value = '';
    resize();
    draft.focus();
    goLatest();
  }
};
$('stop').onclick = () => post('stop');
$('resume').onclick = () => post('resume');
$('jump').onclick = goLatest;
thread.onscroll = showJump;
window.addEventListener('resize', () => { resize(); showJump(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
resize();
refreshUI();
poll();
setInterval(poll, 1400);
