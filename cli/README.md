# TrackQA CLI

The official CLI for connecting AI coding assistants (Google Antigravity, VS Code, Windsurf, Claude Code, Codex) to TrackQA.

## Usage

Copy the project-specific setup command from **TrackQA → Project Settings → AI Integrations** and run it in your terminal:

```bash
npx trackqa setup --project <project-id>
```

## How It Works

1. **System Terminal**: Run the copied command in your system terminal (Command Prompt, PowerShell, or Terminal) inside your project folder.
2. **Browser Authorization**: Launches a short-lived loopback server on `127.0.0.1` and opens your browser locked to that specific project for confirmation.
3. **Safe Configuration**: Automatically detects installed AI coding assistants and writes the project-scoped TrackQA MCP config without exposing credentials in Git.
4. **Reload & Verify**: If your AI IDE was already open, refresh MCP servers or reload the window, then paste the Verify Connection prompt from Project Settings into your AI chat.

## Supported Clients

- **Google Antigravity** (`~/.gemini/config/mcp_config.json`)
- **VS Code** (`.vscode/mcp.json`)
- **Windsurf** (`~/.codeium/windsurf/mcp_config.json`)
- **Claude Code** (`claude mcp add` / `.mcp.json`)
- **Codex CLI** (`~/.codex/config.toml`)

