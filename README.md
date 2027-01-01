# Fitness World GymOS

Trainer-operated gym management for member enrollment, membership plans, attendance, payment receipts, balances, renewals, follow-ups, and operational reporting.

## Start locally

Requires Node.js 20.19.6 or newer.

```bash
npm install
npm run dev
```

The frontend runs at `http://localhost:5173`; the Express API health endpoint is `http://localhost:4000/health`.

For a local sample-data preview, explicitly set `VITE_DEMO_MODE=true` in `frontend/.env.local`. Preview records are temporary and message sends are disabled. For real records, configure Supabase Auth and `VITE_API_BASE_URL`; production must omit/disable demo mode. Read `.env.example` carefully: frontend `VITE_` values are public, and database/service-role/provider secrets are server-only.

## Main product rules

- A trainer adds and manages members, selects the plan, and records only the payment received.
- Partial payment leaves a visible balance and receipt. Payment completion does not renew a plan.
- Expiry and balance reminders call the trainer's attention; the trainer decides whether and when to renew.
- Sundays and gym closures block attendance only; plan dates remain calendar-based.
- Member, payment, attendance, renewal, and closure data is scoped to the authenticated trainer.

## Verify changes

```bash
npm run typecheck
npm run build
npm run test:unit
npm run test:e2e
npm run test:worker
npm audit
```

Install the local browser for E2E once with `npx playwright install chromium`.

## Project map

- `frontend` — React 19, TypeScript, Vite, Tailwind, Motion, Zustand, React Hook Form, Zod.
- `backend` — Express/TypeScript alternative/local API.
- `workers/gymos-api` — documented production Cloudflare Worker API.
- `whatsapp-gateway` — isolated WhatsApp session gateway.
- `supabase/migrations` — ordered schema, RLS, triggers, and atomic RPCs.
- `tools/gymos-mcp` — read-only MCP bridge using the trainer's API session.
- `docs` — product requirements, architecture, roadmap, lifecycle spec, UX brief, database design, security review, implementation plan, and deployment guide.

## Product and engineering documents

- [PRD](PRD.md)
- [Architecture and codebase analysis](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Member lifecycle technical spec](docs/specs/MEMBER_LIFECYCLE.md)
- [UI/UX design brief](docs/UI_UX_DESIGN_BRIEF.md)
- [Implementation plan](docs/IMPLEMENTATION_PLAN.md)
- [Database design and connection](docs/DATABASE.md)
- [Security review](docs/SECURITY_REVIEW.md)
- [Member and trainer workflow guide](docs/MEMBER_AND_TRAINER_WORKFLOW.md)
- [UptimeRobot setup](docs/UPTIMEROBOT_SETUP.md)
- [MCP server setup](tools/gymos-mcp/README.md)
- [Deployment guide](docs/DEPLOYMENT.md)
