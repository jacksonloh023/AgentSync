// Opt-in integration check. Consumes three included-plan turns. It never
// loads the user's conversation, environment keys, or project files.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import * as clients from './providers.mjs';
import { Team } from './team.mjs';

// The default Node test discovery can load this file. Only a direct, explicit
// invocation may contact the installed clients or consume plan allowance.
if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length === 3 && process.argv[2] === '--live') await runLiveCheck();
  else console.log('Skipped live handoff. Use node live-test.mjs --live for three subscription turns.');
}

async function runLiveCheck() {
  const store = {load:()=>({host:'codex',messages:[]}),save(){}};
  const team = new Team(store,{
    probe: clients.probe,
    async chat(id,prompt,signal) {
      const phase = team.state.active.phase;
      console.log(phase,id);
      if (phase === 'reply') team.host('gemini');
      const answer = await clients.chat(id,prompt,signal);
      console.log(answer.slice(0,320));
      return answer;
    }
  });
  await team.check();
  for (const agent of Object.values(team.state.agents)) assert.ok(agent.ready,agent.detail);
  team.send('A short teamwork exercise. In the opening, Codex invents an unusual two-word team name using only English letters and writes it as TEAM=First Second. Ask your partner to repeat it. The reviewer quotes the same TEAM= line and suggests one benefit of this name. The final host also quotes the same TEAM= line and confirms the choice. Each turn must be under 35 words.');
  await team.finished;
  assert.equal(team.state.error,null);
  const replies = team.state.messages.filter(m=>m.phase);
  assert.deepEqual(replies.map(m=>m.author),['codex','gemini','gemini']);
  const chosen = replies[0].text.match(/TEAM\s*=\s*([a-z]+ [a-z]+)/i)?.[1];
  assert.ok(chosen, 'Could not verify first response format.');
  assert.ok(replies.every(m=>m.text.toLowerCase().includes(chosen.toLowerCase())));
  console.log('PASS: real exchange, mid-run handoff, context verified.');
}
