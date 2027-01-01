# AgentSync

Ask Codex and Gemini one question in a shared browser chat. The host proposes an answer and asks the other agent to review it. You see both contributions and can choose who writes the final answer without copying the conversation between apps.

**Windows prototype · Node.js 22+ · No npm dependencies · [MIT license](LICENSE)**

AgentSync runs the room on your PC. The installed clients send text to OpenAI and Google using your existing sign-ins. There is no API key field or automatic switch to a paid API. **Live turns use your plan allowances and may consume credits.** Check [usage and billing](#usage-and-billing) before sending a prompt.

## Try a handoff

After [setup](#set-up-on-windows), Codex hosts the first conversation. Choose **Compare databases** or send this prompt.

> Five people update stock from different laptops. Compare SQLite and PostgreSQL for our inventory app. Which would you choose, and what could go wrong?

| Turn | What to look for |
| --- | --- |
| 1. Opening | Codex proposes a database and asks Gemini to challenge an assumption. |
| 2. Review | Gemini responds to the proposal. While it reviews, select **Gemini** under **Choose host**. |
| 3. Final answer | Gemini now weighs both arguments and gives you one recommendation. |

Follow up with *“What changes if every laptop has to work offline?”* Gemini opens, Codex reviews, and Gemini concludes. Both receive the recent discussion along with your question.

Switching hosts leaves the current turn running. The agent that didn't open always reviews. If the final answer has already started, your selection applies to the next exchange.

```mermaid
sequenceDiagram
    participant You
    participant Room as AgentSync
    participant C as Codex
    participant G as Gemini
    You->>Room: Ask a question
    Room->>C: Request an opening proposal
    C-->>Room: Proposal and a question for Gemini
    Room->>G: Request an independent review
    You->>Room: Switch host to Gemini
    G-->>Room: Review and corrections
    Room->>G: Combine both contributions
    G-->>Room: Final answer
    Room-->>You: Keep the discussion for follow-up
```

## Set up on Windows

Clone the repository or extract the downloaded ZIP into a private, writable folder on a trusted single-user PC. The Windows launchers and adapters expect these exact files. Installing a command elsewhere on `PATH` won't make it discoverable.

| Requirement | Expected location |
| --- | --- |
| [Node.js](https://nodejs.org/) 22 or newer | `%ProgramFiles%\nodejs\node.exe` |
| [Codex CLI](https://developers.openai.com/codex/auth) | `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` |
| [Google Antigravity CLI](https://antigravity.google/docs/install/?tab=cli) for Gemini | `%LOCALAPPDATA%\agy\bin\agy.exe` |

1. Run `codex login` in a terminal and choose **Sign in with ChatGPT**.
2. Double-click **Sign in Gemini.cmd** or run `agy login`. Choose a personal Google plan and leave Google Cloud billing disabled.
3. Double-click **Start AgentSync.cmd**. Keep the terminal open. Wait for **2 agents ready** in the browser. Select the connection status for details or **Check again** after changing a sign-in.
4. Type your question and press **Enter**. Use **Shift+Enter** for a new line. Each message can contain up to 6,000 characters.

The original prototype used Node.js 24, Codex CLI 0.167.0 and Antigravity CLI 1.6.6. Changes to CLI flags or sign-in, quota and reply formats can block a connection.

## Usage and billing

- A completed exchange normally uses three model turns. **Stop** interrupts work locally. A submitted request may still count against your plan. **Resume** requests the unfinished turn again and continues from there. AgentSync does not automatically retry failures.
- **Codex** checks for ChatGPT sign-in before each turn and requests that login method. Review [ChatGPT credits](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business) and auto-reload settings. Credits may be used after included usage runs out.
- **Gemini** checks the Google profile, quota information and available models during setup. Each request sets `useG1Credits: false` to disable [credit overages](https://antigravity.google/docs/plans/). AgentSync cannot guarantee a zero bill or control provider-side charges.

## Your room and your data

### What the agents receive

Each turn includes the current exchange so far and up to 18 preceding messages within an 18,000-character history budget. This includes the other agent's contributions. Only share text appropriate for both providers. The clients start in empty temporary directories with tool restrictions. AgentSync is for text discussion and does not import external chats or edit your repository.

**Choose New chat before changing accounts** to separate histories. Avoid changing accounts during an exchange. After a restart or connection check, AgentSync asks before sharing existing history. It rechecks the Google profile, but Codex reports only the login method. An account switch between a check and a request can go undetected.

### What stays on disk

AgentSync stores the host and transcript in plain text in `.local/chat.json`, ignored by Git. The room holds up to 4,096 entries and 8 MiB, with space reserved for remaining replies. Sending a new task skips any paused turns but keeps earlier messages in context. Copy anything you need before choosing **New chat**. It clears the local conversation, keeps the selected host and cannot erase provider records.

All authorized tabs share one room at `127.0.0.1:47831`. Each server start creates a private launch file with a session credential. The page clears the URL fragment and uses tab session storage for reloads. Keep the file and launch URL private. Other programs running as you may read them. See [Security](SECURITY.md).

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| **Setup needed** | [Check installation paths offline](#check-installation-paths-offline) first. If the files exist, check `codex login status`, `agy login --status`, `agy usage` and `agy models` locally. Keep account details private. |
| Google Cloud or Enterprise profile detected | Select a personal plan in Antigravity's account settings, then choose **Check again**. |
| **Disconnected** or closed tab | With the server still running, open `%LOCALAPPDATA%\AgentSync\Open AgentSync.html` in File Explorer. The bare address cannot unlock the room. Check the last saved message before resending. |
| Port 47831 is occupied | A second launch stops without opening a browser. Reopen the existing room or close the old server before starting again. |
| Exchange paused | Fix the connection or wait for quota to reset. Select **Check again**, then **Resume** once both agents are ready. |

Closing a browser tab leaves the server running. To shut it down, press **Ctrl+C** in its terminal or double-click **Stop AgentSync.cmd**.

### Check installation paths offline

If `codex` or `agy` works in a terminal but AgentSync says **Setup needed**, open PowerShell as the same Windows user who starts AgentSync. This check looks for the three files in the [setup table](#set-up-on-windows). It runs no client and sends no prompt.

```powershell
[pscustomobject]@{
    Node   = Test-Path -LiteralPath "$env:ProgramFiles\nodejs\node.exe" -PathType Leaf
    Codex  = Test-Path -LiteralPath "$env:LOCALAPPDATA\Programs\OpenAI\Codex\bin\codex.exe" -PathType Leaf
    Gemini = Test-Path -LiteralPath "$env:LOCALAPPDATA\agy\bin\agy.exe" -PathType Leaf
}
```

- **Example — Node True, Codex False, Gemini True.** Check the Codex installation first. Windows may find another copy on `PATH` while AgentSync cannot see the file it needs. Check the official install location and file access for this user, then restart AgentSync. Signing in again cannot fix a missing file.
- **All three True.** The files exist. To check client readiness and sign-in with the same Node executable as the launcher, run `& "$env:ProgramFiles\nodejs\node.exe" .\check.mjs` in PowerShell from the project folder. This separate step can contact the providers. Keep the results private.

## Development

Run these commands from the project folder. No install step is required for the offline tests.

| Command | Purpose |
| --- | --- |
| `node --test test/providers.test.mjs test/ui-server.test.mjs` | Run the full offline suite with simulated clients. |
| `node server.mjs` | Start the room and print the private launch file path. |
| `node server.mjs --stop` | Request shutdown by removing the launch file. |
| `node check.mjs` | Check client readiness without a model prompt. |
| `node check.mjs --live` | Request one short reply from each ready client using plan allowance. |
| `node live-test.mjs --live` | Exercise a three-turn handoff using plan allowance and an isolated in-memory chat. |

The offline suite covers simulated clients, room storage, host changes and HTTP requests. It does not verify live accounts, provider billing or browser behavior. See [the test guide](CONTRIBUTING.md#run-the-offline-tests) for the expected count and prerequisites.

## Proposed roadmap

- Expand offline coverage for changes to CLI output with synthetic examples.
- Make it easier to see which older messages will be included in the next turn.
- Document compatibility across more client versions and Windows installation layouts.

Read the [architecture guide](docs/architecture.md) and [contributing guide](CONTRIBUTING.md) to get started. Keep transcripts, launch files, credentials and raw CLI output out of issues and pull requests.

## License

AgentSync is available under the [MIT license](LICENSE). It is an independent project. The official clients and their services have their own terms.
