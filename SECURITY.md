# Security

## Report a vulnerability privately

If the repository offers **Security → Report a vulnerability**, use that form. Otherwise, use a private contact method published by a maintainer. If none is listed, ask publicly for a private reporting channel without describing the vulnerability.

Include the affected revision, operating system, relevant client versions, expected behavior and impact. Give the smallest reproduction you can using fictional data. Keep credentials, private launch files and URLs, account identifiers, chat history and raw client logs out of reports and public posts.

## Protect your room

Use AgentSync on a trusted, single-user computer. Keep the server on loopback. Anyone with the current launch credential and access to the local server can read the room and submit work using your signed-in clients.

- Treat `%LOCALAPPDATA%\AgentSync\Open AgentSync.html` and its redirect URL like a password. If exposed, stop the server with **Ctrl+C** or **Stop AgentSync.cmd**. Restarting creates a new credential. Closing the tab leaves the server running.
- Keep the checkout private. The local transcript in `.local/chat.json` is plain text. Git ignore rules do not protect files in backups, shared folders or manually created archives.
- Both providers receive conversation context. Choose **New chat** before switching accounts to keep histories separate. Clearing the room cannot remove copies already sent to providers.

The [architecture guide](docs/architecture.md) explains account checks and their limits.
