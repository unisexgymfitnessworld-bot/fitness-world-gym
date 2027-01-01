import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";

type JsonRecord = Record<string, unknown>;
type MemberRow = {
  id: string;
  regNo: string;
  name: string;
  planType: string;
  membershipStart: string;
  membershipDue: string;
  feesAmount: number;
  paymentStatus: string;
  status: string;
  openingBalanceAmount: number;
  balanceAmount: number;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function loadConfig(): { apiBase: URL; accessToken: string } {
  const rawBase = process.env.GYMOS_API_BASE_URL?.trim();
  const accessToken = process.env.GYMOS_ACCESS_TOKEN?.trim();
  if (!rawBase || !accessToken) {
    throw new Error("Set GYMOS_API_BASE_URL and GYMOS_ACCESS_TOKEN before starting GymOS MCP.");
  }

  let apiBase: URL;
  try {
    apiBase = new URL(rawBase.endsWith("/") ? rawBase : `${rawBase}/`);
  } catch {
    throw new Error("GYMOS_API_BASE_URL must be a valid HTTPS API URL.");
  }

  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(apiBase.hostname);
  if (!localHost && apiBase.protocol !== "https:") {
    throw new Error("GYMOS_API_BASE_URL must use HTTPS outside localhost.");
  }
  if ((apiBase.protocol !== "https:" && apiBase.protocol !== "http:") || apiBase.username || apiBase.password || apiBase.search || apiBase.hash) {
    throw new Error("GYMOS_API_BASE_URL must be an HTTPS API origin/path without embedded credentials or query parameters.");
  }

  return { apiBase, accessToken };
}

const config = loadConfig();

async function apiGet(path: string): Promise<unknown> {
  const url = new URL(path.replace(/^\//, ""), config.apiBase);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error("GymOS API is unavailable or timed out. Check the API URL and network connection.");
  }

  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > 1_000_000) throw new Error("GymOS API response exceeded the safe response size.");
  const raw = await response.text();
  if (raw.length > 1_000_000) throw new Error("GymOS API response exceeded the safe response size.");

  if (!response.ok) {
    if (response.status === 401) throw new Error("GymOS session expired. Refresh GYMOS_ACCESS_TOKEN and restart this MCP server.");
    if (response.status === 403) throw new Error("This GymOS account is not authorized for the requested trainer data.");
    if (response.status === 429) throw new Error("GymOS is receiving too many requests. Wait briefly and try again.");
    throw new Error(`GymOS API request failed with status ${response.status}.`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error("GymOS API returned an unreadable response.");
  }
  if (!isRecord(payload) || payload.success !== true || !("data" in payload)) {
    throw new Error("GymOS API did not return a successful data response.");
  }
  return payload.data;
}

function mapMember(value: unknown): MemberRow | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    regNo: typeof value.regNo === "string" ? value.regNo : "",
    name: typeof value.name === "string" ? value.name : "Member",
    planType: typeof value.planType === "string" ? value.planType : "Unknown",
    membershipStart: typeof value.membershipStart === "string" ? value.membershipStart : "",
    membershipDue: typeof value.membershipDue === "string" ? value.membershipDue : "",
    feesAmount: typeof value.feesAmount === "number" ? value.feesAmount : 0,
    paymentStatus: typeof value.paymentStatus === "string" ? value.paymentStatus : "Unknown",
    status: typeof value.status === "string" ? value.status : "Unknown",
    openingBalanceAmount: typeof value.openingBalanceAmount === "number" ? value.openingBalanceAmount : 0,
    balanceAmount: typeof value.balanceAmount === "number" ? value.balanceAmount : 0,
  };
}

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

async function safeTool<T>(work: () => Promise<T>) {
  try {
    return textResult(await work());
  } catch (error) {
    const message = error instanceof Error ? error.message : "GymOS request failed.";
    return { content: [{ type: "text" as const, text: message }], isError: true };
  }
}

function createServer(): McpServer {
  const server = new McpServer({ name: "fitness-world-gymos", version: "1.0.0" });

  server.registerTool(
    "list_members",
    {
      title: "List trainer members",
      description: "Search the authenticated trainer's members. Returns a privacy-minimized list without phone numbers, addresses, or health/training notes.",
      inputSchema: z.object({
        search: z.string().trim().max(80).optional(),
        status: z.enum(["Scheduled", "Active", "Expired", "Suspended", "Deleted"]).optional(),
        payment: z.enum(["Paid", "Pending", "Partially Paid"]).optional(),
        dueSoon: z.boolean().optional(),
        page: z.number().int().min(1).max(1000).default(1),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    },
    async ({ search, status, payment, dueSoon, page, limit }) => safeTool(async () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (search) params.set("search", search);
      if (status) params.set("status", status);
      if (payment) params.set("payment", payment);
      if (dueSoon) params.set("due_soon", "true");
      const data = await apiGet(`members?${params.toString()}`);
      if (!Array.isArray(data)) throw new Error("GymOS returned an invalid member list.");
      return { members: data.map(mapMember).filter((member): member is MemberRow => member !== null), page, limit };
    }),
  );

  server.registerTool(
    "list_open_balances",
    {
      title: "List members with a balance",
      description: "List authenticated trainer members with any remaining balance, including carried prior-plan debt. Does not send reminders or change records.",
      inputSchema: z.object({ page: z.number().int().min(1).max(1000).default(1), limit: z.number().int().min(1).max(100).default(50) }),
    },
    async ({ page, limit }) => safeTool(async () => {
      const params = new URLSearchParams({ open_balance: "true", page: String(page), limit: String(limit) });
      const data = await apiGet(`members?${params.toString()}`);
      if (!Array.isArray(data)) throw new Error("GymOS returned an invalid balance list.");
      return { members: data.map(mapMember).filter((member): member is MemberRow => member !== null), page, limit };
    }),
  );

  server.registerTool(
    "get_member_snapshot",
    {
      title: "Get member membership snapshot",
      description: "Get plan, membership dates, and balance summary for a member owned by the authenticated trainer. Omits contact, address, and health notes.",
      inputSchema: z.object({ memberId: z.string().uuid() }),
    },
    async ({ memberId }) => safeTool(async () => {
      const member = mapMember(await apiGet(`members/${encodeURIComponent(memberId)}`));
      if (!member) throw new Error("GymOS returned an invalid member record.");
      return member;
    }),
  );

  server.registerTool(
    "list_upcoming_renewals",
    {
      title: "List upcoming plan end dates",
      description: "List members whose active plans end within the API's configured due-soon window. This is an alert only; renewal remains a trainer decision.",
      inputSchema: z.object({ page: z.number().int().min(1).max(1000).default(1), limit: z.number().int().min(1).max(100).default(50) }),
    },
    async ({ page, limit }) => safeTool(async () => {
      const params = new URLSearchParams({ due_soon: "true", page: String(page), limit: String(limit) });
      const data = await apiGet(`members?${params.toString()}`);
      if (!Array.isArray(data)) throw new Error("GymOS returned an invalid renewal list.");
      return { members: data.map(mapMember).filter((member): member is MemberRow => member !== null), page, limit, reminderOnly: true };
    }),
  );

  server.registerResource(
    "trainer-workflow",
    "gymos://trainer/workflow",
    { title: "GymOS trainer workflow", description: "Core membership, payment, renewal, and attendance rules.", mimeType: "text/markdown" },
    async (uri) => ({
      contents: [{
        uri: uri.href,
        mimeType: "text/markdown",
        text: [
          "# Trainer workflow rules",
          "- The trainer creates and manages member records.",
          "- A payment receipt records money actually received; outstanding balance remains visible.",
          "- Expiry and dues are alerts. Only the trainer decides whether to renew and which plan to choose.",
          "- Never infer payment from a reminder, and never send a message unless the trainer asks.",
          "- Sundays and named gym closures block attendance only. They do not extend calendar membership dates.",
          "- Treat member/contact/health information as private. The available MCP tools omit phone, address, and health notes.",
        ].join("\n"),
      }],
    }),
  );

  server.registerPrompt(
    "trainer_daily_check",
    {
      title: "Trainer daily check",
      description: "Review upcoming membership and balance items, then give the trainer a concise, privacy-conscious action list. Never renew or message automatically.",
      argsSchema: z.object({ focus: z.string().trim().max(120).optional() }),
    },
    ({ focus }) => ({
      messages: [{
        role: "user" as const,
        content: {
          type: "text" as const,
          text: `Use list_upcoming_renewals and list_open_balances to prepare a concise trainer action list.${focus ? ` The trainer's focus is: ${focus}.` : ""} Separate expiry from unpaid balance, mention the plan end date and amounts, and mark that renewal or messaging requires trainer confirmation. Do not expose contact or health details. If a list is paginated, say which page was reviewed.`,
        },
      }],
    }),
  );

  return server;
}

serveStdio(createServer);
