# Codex Delegation MCP Server (`codex`)

This Model Context Protocol (MCP) server enables orchestrating agents (such as Antigravity or Codex CLI parent sessions) to delegate bounded review and implementation tasks to local `codex exec` workers running in isolated git worktrees.

Originally built for the **Craft-Realm (Thera)** codebase refactoring workflows, this MCP server can be used across any git repository.

## Features

- **Isolated Git Worktrees**: Every worker executes in an ephemeral git worktree branched from the specified base ref (`HEAD` by default), preventing destructive changes or conflicts.
- **Review & Implementation Modes**:
  - `review`: Read-only Codex sandbox (`-s read-only`) ensuring no files are edited or committed.
  - `implement`: Workspace-write sandbox (`-s workspace-write`) modifying only the isolated worktree.
- **Role Guidance**: Special instructions and boundaries for focused roles (`refactor_reviewer`, `test_runner`, `world_architecture_reviewer`, `docs_consistency_reviewer`).
- **Safety & Validation**:
  - Automatically runs post-worker checks (`git status`, `git diff`, `npm test`, `npm run build`, `npm run build:worldgen`).
  - Automatic timeout enforcement (up to 3,600s).
  - Sanitization against secrets / credentials leakage.
  - Concurrency queuing to prevent competing workers from thrashing local capacity.
- **Turbo Mode**: Pass `turbo: true` for automatic in-worktree command approvals (`--approve-for-me`).
- **Request Preview Mode**: Pass `preview: true` (or set `REQUEST_PREVIEW=1`) to dry-run and inspect the exact command, worktree plan, and prompt without executing.

---

## Tool: `delegate_task`

Runs one bounded Codex worker in an isolated git worktree and returns a structured handoff.

### Input Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `task` | `string` | **Yes** | Task prompt and instructions for the worker. |
| `role` | `string` | No | Role context: `refactor_reviewer` (default), `test_runner`, `world_architecture_reviewer`, `docs_consistency_reviewer`. |
| `mode` | `string` | No | `review` (default) or `implement`. |
| `repository` | `string` | No | Absolute path to the git repository (defaults to cwd). |
| `baseRef` | `string` | No | Git ref or commit SHA to branch from (defaults to `HEAD`). |
| `timeoutSeconds` | `integer`| No | Timeout in seconds (default: 3600, max: 3600). |
| `skipChecks` | `boolean` | No | Skip post-worker checks if worktree cannot run them. |
| `turbo` | `boolean` | No | Auto-approve worker command executions inside worktree. |
| `preview` | `boolean` | No | Dry-run preview of prompt and command. |

### Output

Returns structured JSON containing:
- `status`: `'completed'` | `'failed'` | `'timed_out'`
- `summary`: Worker handoff summary.
- `worktree`: Path to the isolated worktree.
- `branch`: Temporary branch name.
- `changedFiles`: List of modified files.
- `diffStat`: Summary diff statistics.
- `checks`: Array of executed check commands with status and output.
- `blockers`: List of any blockers or anomalies encountered.

---

## Configuration

### In Antigravity (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "codex": {
      "command": "node",
      "args": ["/home/gemini/repos/dev-mcp-servers/codex/server.js"]
    }
  }
}
```

### In Codex CLI (`~/.codex/config.toml` or `.codex/config.toml`)

```toml
[mcp_servers.codex]
command = "node"
args = ["/home/gemini/repos/dev-mcp-servers/codex/server.js"]
```

---

## Running Tests

```bash
npm test
# or specifically for codex
npm run test:codex
```
