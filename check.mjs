import { probe, chat } from './providers.mjs';

// Without --live, these are only authentication / model-list checks.
await Promise.all(['codex','gemini'].map(async id => {
  if (process.argv.includes('--gemini-only') && id !== 'gemini') return;
  try {
    const {detail} = await probe(id);
    console.log(id, 'ready:', detail);
    if (process.argv.includes('--live')) {
      const reply = await chat(id, 'Connection test. Use no tools. Reply only with the word READY.');
      console.log(id, 'live response:', /READY/i.test(reply) ? 'READY' : 'received');
    }
  } catch (e) {
    process.exitCode = 1;
    console.error(id, e.message);
  }
}));
