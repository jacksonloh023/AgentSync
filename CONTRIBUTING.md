# Contributing to AgentSync

You can work on turn scheduling, chat storage, the local HTTP API and client parsing without signing into either provider. The [architecture guide](docs/architecture.md) traces a message through these components.

## Run the offline tests

Use Node.js 22 or newer. From the repository root, run the built-in test runner. No package installation is needed.

```sh
node --test test/providers.test.mjs test/ui-server.test.mjs
```

Expect 26 passes, zero failures and zero skips. Three HTTP cases need an available IPv4 loopback listener. One storage case needs a temporary directory that permits hard links. Check the skipped count even when the runner exits successfully. To focus on one area, pass a single test file.

| Test file | Where to add a regression case |
| --- | --- |
| [test/ui-server.test.mjs](test/ui-server.test.mjs) | Host changes, cancellation, recovery, persistence, history confirmation and local requests |
| [test/providers.test.mjs](test/providers.test.mjs) | Sign-in checks, model selection, CLI options and reply parsing |

Use synthetic messages, temporary stores and simulated CLI output. When adapting to a new client format, cover both a valid response and an ambiguous or conflicting one. An unverifiable account should stay disconnected.

## Check changes with real clients

This step is optional. See the [Windows setup](README.md#set-up-on-windows) first. Starting the app or running `node check.mjs` checks real client connections without submitting a chat prompt. The [live checks](README.md#development) send prompts and can consume allowance or credits.

## Open a pull request

- Describe the behavior before and after the change. Include reproduction steps for a bug.
- List the checks you ran and any gaps. For UI changes, a screenshot with fictional chat text helps reviewers.
- Review `git diff --cached` for personal data, launch credentials and diagnostics. Keep local chat files and client profiles out of the patch.

For suspected vulnerabilities, follow the [private reporting guidance](SECURITY.md).
