# Souieba plugin for Codex

This plugin installs the Souieba skill and configures its local MCP server together. It runs `npx --yes souieba@latest mcp` on the user's computer, so the Person keys remain local. Node.js 24 or newer is required.

## Install

Add the Souieba marketplace and install the plugin:

```sh
codex plugin marketplace add tetra-mix/souieba --sparse .agents/plugins
codex plugin add souieba@souieba
```

Start a new Codex session after installation. Ask the Souieba skill to set up a Person if this computer has not been initialized yet. The first run may take a little longer while `npx` downloads the CLI.

To remove it later:

```sh
codex plugin remove souieba@souieba
codex plugin marketplace remove souieba
```

This local plugin runs a stdio MCP server and is intended for Codex running on the computer where Souieba is configured. The npm CLI and the GitHub Agent Skill install remain available for other agents.
