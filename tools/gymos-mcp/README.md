# Fitness World GymOS MCP

A local **read-only** Model Context Protocol server for a trainer's GymOS workspace. It uses the official MCP TypeScript SDK v2 over stdio and calls the same tenant-scoped GymOS API as the application. MCP tools never connect directly to PostgreSQL or use Supabase service-role credentials.

The official SDK documents `McpServer.registerTool`, resources, prompts, and `serveStdio` for this server shape: [MCP TypeScript SDK v2](https://ts.sdk.modelcontextprotocol.io/v2/). The MCP server runs as a local child process; API authorization uses the configured trainer's Supabase access token.

## Exposed tools

- `list_members`: bounded search/filter/page; returns plan/status/dates and balance, no contact/address/health notes.
- `list_open_balances`: server-filtered outstanding balances, including carried prior-plan balance.
- `get_member_snapshot`: one trainer-owned member summary by UUID; PII minimised.
- `list_upcoming_renewals`: uses the API due-soon window; informational only.

## Resource and prompt

- Resource `gymos://trainer/workflow` describes trainer ownership, receipts, manual renewal, and closure rules.
- Prompt `trainer_daily_check` asks the model to review paged balance/expiry results, separate actions, and never renew/message automatically.

## Setup

Requires Node 20.19.6+ and a GymOS API URL. From the repo root install dependencies, then set `GYMOS_API_BASE_URL` to the Worker `/api` URL and `GYMOS_ACCESS_TOKEN` to a short-lived access token for the intended trainer. Start using `npm run mcp` or configure your MCP host to run `npm run start --workspace @fitness-world/gymos-mcp` from this repo.

Example local MCP host configuration (replace paths and environment values locally; never commit the token). `--silent` keeps npm's banner off stdout, which the stdio protocol reserves for JSON-RPC messages:

```json
{
  "mcpServers": {
    "fitness-world-gymos": {
      "command": "npm",
      "args": ["run", "--silent", "start", "--workspace", "@fitness-world/gymos-mcp"],
      "cwd": "/absolute/path/to/fitness-world-main",
      "env": {
        "GYMOS_API_BASE_URL": "https://your-worker.example/api/",
        "GYMOS_ACCESS_TOKEN": "<short-lived trainer access token>"
      }
    }
  }
}
```

The base URL must use HTTPS except localhost. The process rejects embedded URL credentials/query/hash, uses fixed API paths, blocks redirects, limits response size and request duration, and sends bearer tokens only to that configured API. Errors are sanitized and tokens are never logged. Token expiry requires refreshing the environment value and restarting the process.

## Security and limitations

- Run it only for the trainer whose access token is configured. The Worker remains responsible for authentication and tenant scoping.
- Do not use service-role keys, developer tokens, shared long-lived tokens, or production secrets in MCP host config.
- MCP transport is local stdio; it does not expose a network listener. Host process access to the environment is equivalent to access to that trainer's API session.
- No write/send tools are registered. The server does not renew plans, collect payments, send SMS/WhatsApp, or modify attendance.
- API rate limits and token expiry apply. A request failure never means a record was changed.
- This package is intentionally narrow; review privacy/authorization and add audit controls before any write-capable tool is considered.
