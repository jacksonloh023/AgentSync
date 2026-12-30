# How AgentSync routes a conversation

One Node.js process owns one room. Every authorized browser tab sees the same host, transcript and active turn. Codex and Gemini communicate through the transcript assembled by AgentSync.

## Opening the room

1. On Windows, **Start AgentSync.cmd** runs [server.mjs](../server.mjs) with `--open`. The server binds to `127.0.0.1:47831` before loading the room or opening a browser.
2. The server creates a fresh session credential and writes a private HTML launcher under `%LOCALAPPDATA%\AgentSync`. Its redirect carries the credential in the URL fragment.
3. [public/app.js](../public/app.js) removes the fragment, keeps the credential in tab session storage when available and sends it in the `X-AgentSync` header. The server checks the request host, origin when present and API credential.
4. The browser polls `GET /api/state` with an ETag and posts actions such as `send`, `host` and `stop`. A disconnected tab locks. The private launcher reopens the room.

## Who speaks next

[Team](../team.mjs) runs one exchange at a time. Both clients must be ready before the user can send or resume.

| Phase | Speaker | Example if Gemini takes over during opening |
| --- | --- | --- |
| Opening | Host when the opening starts | Codex |
| Review | Other agent, determined by who opened | Gemini |
| Final answer | Host when the final turn starts | Gemini |

Changing hosts lets the current turn finish. A switch during the final answer affects the next exchange.

For each turn, `promptFor` includes the current exchange. It adds up to 18 preceding messages with a combined limit of 18,000 characters, skipping system notes. After a server restart or connection recheck, the browser asks for confirmation before sharing existing messages again.

## Client and billing boundaries

[providers.mjs](../providers.mjs) starts the installed CLIs without a shell, with a restricted environment and a fresh temporary working directory. Prompts travel through standard input. The adapter parses structured output and requires a completed response.

- **Codex** checks for ChatGPT sign-in before each turn. The status identifies the login method only.
- **Gemini** uses Antigravity CLI. Connection checks verify personal sign-in, quota labels and model availability. Each turn rechecks settings and the Google profile and requests `useG1Credits: false`.

Checks and requests run in separate processes, so an account switch can go undetected. AgentSync has no pay-as-you-go API fallback. Providers control usage accounting, and ChatGPT may consume plan credits.

## Interruption and recovery

`fileStore` saves the host, messages and an in-progress flag in `.local/chat.json`. It validates the room, writes a temporary file and renames it into place. The team saves a new request before dispatch and records completed work before the next turn.

**Stop** aborts the active request and ignores late replies. A restart reconstructs the next phase from saved messages. **Resume** explicitly requests the unfinished turn and continues from there. An interrupted request may already have counted toward usage.
