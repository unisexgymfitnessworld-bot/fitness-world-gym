import { renderReceiptPdf, validateReceiptDocument } from "../../../whatsapp-gateway/receipt-pdf.js";

const EXPIRY_CRON = "30 18 * * *"; // 00:00 Asia/Kolkata, Cloudflare cron is UTC.
const SMS_CRON = "30 3 * * *"; // 09:00 Asia/Kolkata, Cloudflare cron is UTC.
const ONE_DAY_MS = 86_400_000;
const TIME_ZONE = "Asia/Kolkata";
const DEVELOPER_INCIDENT_EMAIL = "digimartrix26@gmail.com";
const REMINDER_CATCHUP_DAYS = 7;

const GENDERS = new Set(["Male", "Female", "Other"]);
const GOALS = new Set(["Weight Loss", "Weight Gain", "Muscle Gain", "General Fitness", "Other"]);
const PLAN_TYPES = new Set(["1 Month", "2 Months", "3 Months", "6 Months", "1 Year", "Custom"]);
const PAYMENT_STATUSES = new Set(["Paid", "Pending", "Partially Paid"]);
const PAYMENT_METHODS = new Set(["Cash", "UPI", "Card", "Bank Transfer", "Other"]);
const STATUS_VALUES = new Set(["Scheduled", "Active", "Expired", "Suspended", "Deleted"]);
const TRAINING_TYPES = new Set(["Personal", "General", "Couple"]);
const ACCOUNT_ROLE_LIMITS = new Map([["developer", 1], ["trainer", 3]]);
const logBuffer = [];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FIXED_PLAN_MONTHS = new Map([
  ["1 Month", 1],
  ["2 Months", 2],
  ["3 Months", 3],
  ["6 Months", 6],
  ["1 Year", 12],
]);

class ApiError extends Error {
  constructor(status, code, message, retryAfterSeconds) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handleRequest(request, env, ctx);
    } catch (error) {
      return errorResponse(request, env, error);
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(handleScheduled(controller, env));
  },
};

export class RateLimitDurableObject {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/check") {
      return new Response("Not found", { status: 404 });
    }

    let policy;
    try {
      policy = await request.json();
    } catch {
      return Response.json({ error: "Invalid rate-limit policy" }, { status: 400 });
    }

    const { windowMs, maxRequests } = policy ?? {};
    if (!Number.isInteger(windowMs) || windowMs < 1_000 || windowMs > ONE_DAY_MS ||
        !Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 1_000) {
      return Response.json({ error: "Invalid rate-limit policy" }, { status: 400 });
    }

    const now = Date.now();
    const current = this.ctx.storage.kv.get("bucket");
    if (!current || now >= current.resetAt) {
      const next = { count: 1, resetAt: now + windowMs };
      this.ctx.storage.kv.put("bucket", next);
      await this.ctx.storage.setAlarm(next.resetAt);
      return Response.json({ allowed: true, remaining: maxRequests - 1 });
    }

    if (current.count >= maxRequests) {
      return Response.json({
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1_000)),
      });
    }

    this.ctx.storage.kv.put("bucket", { ...current, count: current.count + 1 });
    return Response.json({ allowed: true, remaining: maxRequests - current.count - 1 });
  }

  alarm() {
    this.ctx.storage.kv.delete("bucket");
  }
}

async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }

  if ((url.pathname === "/health" || url.pathname === "/api/health") && method === "HEAD") {
    return new Response(null, { status: 200, headers: corsHeaders(request, env) });
  }

  if ((url.pathname === "/health" || url.pathname === "/api/health") && method === "GET") {
    await keepSupabaseAlive(env);
    return jsonResponse(request, env, {
      status: "ok",
      timestamp: new Date().toISOString(),
      runtime: "cloudflare-worker",
    });
  }


  const path = normalizeApiPath(url.pathname);

  // Private VPS-to-Worker webhook. This must be checked before trainer auth.
  if (path === "/internal/whatsapp/payment-claim" && method === "POST") {
    const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!constantTimeSecretMatches(bearer, env.WHATSAPP_GATEWAY_TOKEN ?? "")) {
      throw new ApiError(401, "UNAUTHORIZED", "Invalid gateway credentials");
    }
    const body = await parseJsonBodyLimited(request, 4_096);
    const data = await receiveIncomingPaymentClaim(env, body, ctx);
    return jsonResponse(request, env, { success: true, data }, 202);
  }

  if (path === "/auth/login" && method === "POST") {
    await applyRateLimit(request, env, "login", 15 * 60 * 1000, 10);
    const body = await parseJsonBody(request);
    return jsonResponse(request, env, { success: true, data: await loginTrainer(env, body) });
  }

  const authUser = await authenticateTrainer(request, env);

  if (path === "/trainer/data-export" && method === "GET") {
    assertTrainerWorkspace(authUser);
    if (!authUser.workspaceLinked) throw new ApiError(403, "WORKSPACE_REQUIRED", "Join the shared gym first.");
    const data = await supabaseJson(env, "/rpc/prepare_gym_export", { method: "POST", body: JSON.stringify({p_owner: workspaceOwnerId(authUser)}) });
    return jsonResponse(request, env, {success:true,data});
  }
  if (path === "/trainer/data-restore" && method === "POST") {
    assertTrainerWorkspace(authUser);
    if (!authUser.workspaceLinked) throw new ApiError(403, "WORKSPACE_REQUIRED", "Join the shared gym first.");
    await applyRateLimit(request, env, `gym-restore:${authUser.id}`, 60_000, 3);
    const input = await parseJsonBodyLimited(request, 5_000_000);
    if (input.confirmation !== "RESTORE GYM DATA" || !input.data || typeof input.data !== "object" || Array.isArray(input.data))
      throw new ApiError(400, "INVALID_BACKUP", "Choose a gym backup and confirm the restore.");
    const result = await supabaseJson(env, "/rpc/restore_gym_core", { method: "POST",
      body: JSON.stringify({ p_owner: workspaceOwnerId(authUser), p_data: input.data }) });
    return jsonResponse(request, env, { success: true, data: result });
  }
  if (path === "/trainer/data-reset" && method === "POST") {
    assertTrainerWorkspace(authUser);
    if (!authUser.workspaceLinked) throw new ApiError(403, "WORKSPACE_REQUIRED", "Join the shared gym first.");
    const input = await parseJsonBodyLimited(request, 1024);
    if (input.confirmation !== "DELETE GYM DATA" || !/^[a-f0-9]{64}$/.test(input.digest ?? "")) throw new ApiError(400,"EXPORT_REQUIRED","Export your gym data and type DELETE GYM DATA first.");
    await supabaseJson(env,"/rpc/reset_gym_data",{method:"POST",body:JSON.stringify({p_owner:workspaceOwnerId(authUser),p_digest:input.digest})});
    return jsonResponse(request,env,{success:true,data:{reset:true}});
  }

  if (path === "/auth/me" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: { trainer: trainerFromUser(authUser) } });
  }

  if (path === "/auth/logout" && method === "POST") {
    return jsonResponse(request, env, { success: true, data: { message: "Logged out" } });
  }

  if (path === "/trainer/smsgate" && (method === "GET" || method === "PUT" || method === "DELETE")) {
    assertTrainerWorkspace(authUser);
    if (!authUser.workspaceLinked) throw new ApiError(403, "WORKSPACE_REQUIRED", "Join the shared gym first.");
    const owner = workspaceOwnerId(authUser);
    if (method !== "GET") {
      await applyRateLimit(request, env, `workspace-smsgate:${authUser.id}`, 60_000, 10);
      if (method === "DELETE") {
        await supabaseJson(env, `/gym_smsgate_settings?workspace_owner_user_id=eq.${encodeURIComponent(owner)}`, { method: "DELETE" });
      } else {
        const input = await parseJsonBodyLimited(request, 2048);
        const username = requiredString(input.username, "SMSGate username");
        const password = requiredString(input.password, "SMSGate password");
        const deviceId = requiredString(input.deviceId, "SMSGate device ID");
        if ([username, password, deviceId].some(value => value.length > 256) || username.includes(":"))
          throw new ApiError(400, "INVALID_SMSGATE_SETTINGS", "Invalid SMSGate credentials.");
        const encrypted = await encryptSmsGate(env, { username, password, deviceId }, owner);
        await supabaseJson(env, "/gym_smsgate_settings?on_conflict=workspace_owner_user_id", {
          method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify({ workspace_owner_user_id: owner, encrypted_credentials: encrypted, updated_at: new Date().toISOString() }),
        });
      }
    }
    const rows = await supabaseJson(env, `/gym_smsgate_settings?select=workspace_owner_user_id&workspace_owner_user_id=eq.${encodeURIComponent(owner)}&limit=1`);
    return jsonResponse(request, env, { success: true, data: { configured: Boolean(rows?.length) } });
  }

  if (path === "/trainer/workspace-settings" && (method === "GET" || method === "PUT")) {
    assertTrainerWorkspace(authUser);
    if (method === "PUT") {
      if (!authUser.workspaceLinked) throw new ApiError(403, "SHARED_TRAINER_ACCESS_REQUIRED", "This account must join the shared gym before changing its settings.");
      const input = await parseJsonBodyLimited(request, 1024);
      const channel = input?.channel;
      if ((channel !== "sms" && channel !== "whatsapp") || typeof input?.paused !== "boolean") {
        throw new ApiError(400, "INVALID_GYM_REMINDER_SETTING", "Choose a reminder channel and whether to pause it.");
      }
      const provider = getNotificationStatusSummary(await getSystemSettings(env), env);
      if (channel === "sms" && await workspaceSmsGate(env, workspaceOwnerId(authUser))) provider.smsConfigured = true;
      if (!input.paused && !gymReminderProviderReady(provider, channel)) {
        throw new ApiError(409, "REMINDER_PROVIDER_PAUSED", "The developer must enable and configure this channel before the gym can resume reminders.");
      }
      await supabaseJson(env, "/rpc/set_gym_reminder_pause", { method: "POST", body: JSON.stringify({
        p_actor: authUser.id, p_owner: workspaceOwnerId(authUser), p_channel: channel, p_paused: input.paused,
      }) });
    }
    return jsonResponse(request, env, { success: true, data: await getTrainerWorkspaceSettings(env, authUser) });
  }

  if (path === "/trainer-followups/whatsapp" && (method === "GET" || method === "POST")) {
    assertTrainerWorkspace(authUser);
    if (method === "POST") await applyRateLimit(request, env, `trainer-followups:${authUser.id}`, 60_000, 12);
    const result = await configureTrainerFollowups(env, authUser,
      method === "GET" ? { action: "read" } : await parseJsonBodyLimited(request, 1_024), ctx);
    return jsonResponse(request, env, { success: true, data: result });
  }

  if (path === "/owner-reports/settings" && method === "GET") {
    assertTrainerWorkspace(authUser);
    return jsonResponse(request, env, { success: true, data: await getOwnerReportSettings(env, authUser) });
  }

  if (path === "/owner-reports/settings" && method === "PUT") {
    assertTrainerWorkspace(authUser);
    const input = validateOwnerReportSettings(await parseJsonBody(request));
    const ownerUserId = workspaceOwnerId(authUser);
    const existingSettings = await supabaseJson(env, `/gym_owner_report_settings?select=monthly_report_enabled,next_report_period_start&workspace_owner_user_id=eq.${encodeURIComponent(ownerUserId)}&limit=1`);
    const existingRow = existingSettings?.[0] ?? null;
    const nextReportPeriodStart = input.monthlyReportEnabled
      ? existingRow?.monthly_report_enabled && existingRow.next_report_period_start
        ? existingRow.next_report_period_start
        : currentMonthStartInIndia()
      : existingRow?.next_report_period_start ?? null;
    await supabaseJson(env, "/gym_owner_report_settings?on_conflict=workspace_owner_user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        workspace_owner_user_id: ownerUserId,
        monthly_report_enabled: input.monthlyReportEnabled,
        email_enabled: false,
        whatsapp_enabled: true,
        whatsapp_recipient: null,
        next_report_period_start: nextReportPeriodStart,
        updated_by_user_id: authUser.id,
      }),
    });
    return jsonResponse(request, env, { success: true, data: await getOwnerReportSettings(env, authUser) });
  }

  if (path === "/whatsapp-gateway/status" && method === "GET") {
    const canManageGateway = authUser.workspaceLinked || roleFromUser(authUser) === "developer";
    const settings = await getSystemSettings(env);
    const notificationSummary = getNotificationStatusSummary(settings, env);
    const waGatewayUrl = resolveWaGatewayUrl(settings, env);
    if (!waGatewayUrl) {
      return jsonResponse(request, env, {
        success: true,
        data: {
          success: false,
          status: "unconfigured",
          gatewayUrl: "",
          canManageGateway,
          ...notificationSummary,
          error: "WhatsApp gateway URL is not configured. Save the gateway URL in Developer Settings.",
        },
      });
    }
    try {
      const waGatewayToken = resolveWaGatewayToken(settings, env);
      const response = await fetch(`${waGatewayUrl}/status`, {
        headers: waGatewayToken ? { Authorization: `Bearer ${waGatewayToken}` } : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`GATEWAY_STATUS_HTTP_${response.status}`);
      const data = await safeJson(response);
      let qrImage;
      const includeQr = url.searchParams.get("includeQr") !== "false";
      if (canManageGateway && includeQr && response.ok && data?.qrReady === true && waGatewayToken) {
        // A freshly generated QR can briefly report ready before the gateway
        // has finished encoding it. Retry this transient window without
        // resetting the live WhatsApp session.
        for (let attempt = 0; attempt < 3 && !qrImage; attempt += 1) {
          if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 350));
          const qrResponse = await fetch(`${waGatewayUrl}/qr`, {
            headers: { Authorization: `Bearer ${waGatewayToken}` },
            signal: AbortSignal.timeout(10_000),
          });
          const qrPayload = await safeJson(qrResponse);
          if (qrResponse.ok && typeof qrPayload?.qrImage === "string" && qrPayload.qrImage.startsWith("data:image/")) {
            qrImage = qrPayload.qrImage;
          }
        }
      }
      return jsonResponse(request, env, {
        success: true,
        data: { ...data, qrImage, gatewayUrl: canManageGateway ? waGatewayUrl : "", canManageGateway, ...notificationSummary },
      });
    } catch (err) {
      return jsonResponse(request, env, {
        success: true,
        data: {
          success: false,
          status: "unavailable",
          gatewayUrl: canManageGateway ? waGatewayUrl : "",
          canManageGateway,
          ...notificationSummary,
          error: "Unable to reach WhatsApp gateway service. Make sure it is running."
        }
      });
    }
  }

  if (path === "/whatsapp-gateway/reset" && method === "POST") {
    if (!authUser.workspaceLinked && roleFromUser(authUser) !== "developer") {
      throw new ApiError(403, "SHARED_TRAINER_ACCESS_REQUIRED", "Only a linked trainer or the developer can disconnect the gym phone.");
    }
    await applyRateLimit(request, env, `gateway-reset:${authUser.id}`, 60_000, 2);
    const settings = await getSystemSettings(env);
    const waGatewayUrl = resolveWaGatewayUrl(settings, env);
    const waGatewayToken = resolveWaGatewayToken(settings, env);
    if (!waGatewayUrl) {
      throw new ApiError(503, "WHATSAPP_GATEWAY_NOT_CONFIGURED", "Configure your VPS WhatsApp gateway URL before resetting WhatsApp.");
    }
    if (!waGatewayToken) {
      throw new ApiError(503, "WHATSAPP_GATEWAY_NOT_CONFIGURED", "Set a private gateway token before resetting WhatsApp.");
    }
    try {
      const response = await fetch(`${waGatewayUrl}/reset`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${waGatewayToken}`
        },
        signal: AbortSignal.timeout(10_000),
      });
      const data = await safeJson(response);
      if (!response.ok || data?.success !== true) {
        throw new ApiError(response.status || 502, "WHATSAPP_GATEWAY_RESET_FAILED", data?.error ?? "WhatsApp gateway could not be reset.");
      }
      return jsonResponse(request, env, { success: true, data });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      return jsonResponse(request, env, { success: false, error: "Unable to reach WhatsApp gateway service to disconnect." }, 502);
    }
  }

  if (path === "/developer/diagnostics" && method === "GET") {
    assertDeveloper(authUser);
    return jsonResponse(request, env, { success: true, data: await developerDiagnostics(env) });
  }

  if (path === "/gateway-health" && method === "GET") {
    const rows = await supabaseJson(env, "/gateway_health_state?select=status,checked_at,last_connected_at,failure_count,incident_started_at&id=eq.1&limit=1");
    return jsonResponse(request, env, { success: true, data: rows?.[0] ?? null });
  }

  if (path === "/developer/settings" && method === "POST") {
    assertDeveloper(authUser);
    const body = await parseJsonBody(request);
    await saveSystemSettings(env, body);
    return jsonResponse(request, env, { success: true, data: { message: "Settings saved successfully" } });
  }

  if (path === "/developer/test-notification" && method === "POST") {
    assertDeveloper(authUser);
    await applyRateLimit(request, env, "developer-notification", 15 * 60 * 1000, 5);
    const body = await parseJsonBody(request);
    const type = requiredString(body.type, "notification type");
    const phone = requiredString(body.phone, "phone number");
    const message = requiredString(body.message, "test message");

    let requestId;
    if (type === "sms") {
      requestId = await sendSms(env, phone, message);
    } else if (type === "whatsapp") {
      requestId = await sendWhatsApp(env, phone, message);
    } else {
      throw new ApiError(400, "INVALID_NOTIFICATION_TYPE", "Notification type must be sms or whatsapp");
    }

    logInfo("developer_test_notification", { type, phone, requestId });
    return jsonResponse(request, env, { success: true, data: { requestId } });
  }

  if (path === "/developer/logs" && method === "GET") {
    assertDeveloper(authUser);
    return jsonResponse(request, env, { success: true, data: logBuffer });
  }

  if (path === "/developer/ping-db" && method === "GET") {
    assertDeveloper(authUser);
    const start = Date.now();
    let supabaseStatus = "ok";
    try {
      await keepSupabaseAlive(env);
    } catch (err) {
      supabaseStatus = "error";
    }
    const latency = Date.now() - start;
    logInfo("developer_ping_db", { latency, dbStatus: supabaseStatus });
    return jsonResponse(request, env, {
      success: true,
      data: {
        latency,
        supabase: supabaseStatus,
        checkedAt: new Date().toISOString()
      }
    });
  }

  if (path === "/developer/fix" && method === "POST") {
    assertDeveloper(authUser);
    const body = await parseJsonBody(request);
    return jsonResponse(request, env, { success: true, data: await runDeveloperFix(env, body) });
  }

  if (path === "/developer/orphans" && method === "GET") {
    assertDeveloper(authUser);
    return jsonResponse(request, env, { success: true, data: await listUnassignedMembers(env) });
  }

  const orphanAssignMatch = path.match(/^\/developer\/orphans\/([^/]+)\/assign$/);
  if (orphanAssignMatch && method === "POST") {
    assertDeveloper(authUser);
    const memberId = assertUuid(orphanAssignMatch[1], "member id");
    const body = await parseJsonBody(request);
    const targetUserId = assertUuid(body.targetUserId, "target trainer id");
    return jsonResponse(request, env, { success: true, data: await assignOrphanMember(env, memberId, targetUserId) });
  }

  if (path === "/developer/accounts" && method === "GET") {
    assertDeveloper(authUser);
    return jsonResponse(request, env, { success: true, data: await listTrainerAccounts(env, authUser) });
  }

  if (path === "/developer/accounts" && method === "POST") {
    assertDeveloper(authUser);
    return jsonResponse(request, env, { success: true, data: await createTrainerAccount(env, await parseJsonBody(request), authUser) }, 201);
  }

  if (path === "/developer/workspace" && method === "GET") {
    assertDeveloper(authUser);
    return jsonResponse(request, env, { success: true, data: await getTrainerWorkspace(env) });
  }

  if (path === "/developer/workspace/link" && method === "POST") {
    assertDeveloper(authUser);
    const body = await parseJsonBody(request);
    const primaryOwnerUserId = assertUuid(body.primaryOwnerUserId, "primary owner account id");
    const secondaryOwnerUserId = assertUuid(body.secondaryOwnerUserId, "second owner account id");
    const linked = await linkTrainerWorkspace(env, primaryOwnerUserId, secondaryOwnerUserId);
    return jsonResponse(request, env, { success: true, data: linked });
  }

  const accountMatch = path.match(/^\/developer\/accounts\/([^/]+)(?:\/([^/]+))?$/);
  if (accountMatch) {
    assertDeveloper(authUser);
    const accountId = assertUuid(accountMatch[1], "account id");
    const accountAction = accountMatch[2];
    if (accountAction === "transfer" && method === "POST") {
      const body = await parseJsonBody(request);
      const targetUserId = assertUuid(body.targetUserId, "target account id");
      return jsonResponse(request, env, { success: true, data: await transferTrainerWorkspace(env, accountId, targetUserId) });
    }
    if (!accountAction && method === "PATCH") {
      return jsonResponse(request, env, { success: true, data: await updateTrainerAccount(env, accountId, await parseJsonBody(request), authUser) });
    }
    if (!accountAction && method === "DELETE") {
      await deleteTrainerAccount(env, accountId, authUser);
      return jsonResponse(request, env, { success: true, data: { message: "Account deleted" } });
    }
  }

  assertTrainerWorkspace(authUser);

  if (path === "/gym-closures" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: await listGymClosures(env, authUser) });
  }

  if (path === "/gym-closures" && method === "POST") {
    const body = validateGymClosureInput(await parseJsonBody(request));
    return jsonResponse(request, env, { success: true, data: await createGymClosure(env, authUser, body) }, 201);
  }

  const gymClosureMatch = path.match(/^\/gym-closures\/([^/]+)$/);
  if (gymClosureMatch && method === "DELETE") {
    const closureId = assertUuid(gymClosureMatch[1], "gym closure id");
    await deleteGymClosure(env, authUser, closureId);
    return jsonResponse(request, env, { success: true, data: { message: "Closure removed" } });
  }

  if (path === "/members/payments/all" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: await listAllPaymentReceipts(env, authUser) });
  }

  if (path === "/members/renewals/all" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: await listAllRenewalHistory(env, authUser) });
  }

  if (path === "/attendance" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: await listAllAttendance(env, authUser) });
  }

  if (path === "/attendance/latest" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: await listLatestAttendance(env, authUser) });
  }

  if (path === "/members" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: await listMembers(env, authUser, url.searchParams) });
  }

  if (path === "/members" && method === "POST") {
    const body = validateMemberInput(await parseJsonBody(request));
    const signupId = request.headers.get("Idempotency-Key") ?? crypto.randomUUID();
    const member = await createMember(env, authUser, body, assertUuid(signupId, "signup request key"));
    schedulePaymentReceiptDispatch(ctx, env);
    return jsonResponse(request, env, { success: true, data: member }, 201);
  }

  if (path === "/members/bulk" && method === "POST") {
    const body = validateMemberBatchInput(await parseJsonBody(request));
    const signupId = request.headers.get("Idempotency-Key") ?? crypto.randomUUID();
    const members = await createMembers(env, authUser, body, assertUuid(signupId, "signup request key"));
    schedulePaymentReceiptDispatch(ctx, env);
    return jsonResponse(request, env, { success: true, data: members }, 201);
  }

  const memberMatch = path.match(/^\/members\/([^/]+)(?:\/([^/]+))?$/);
  if (memberMatch) {
    const memberId = assertUuid(memberMatch[1], "member id");
    const action = memberMatch[2];

    if (!action && method === "GET") {
      return jsonResponse(request, env, { success: true, data: await getMember(env, authUser, memberId) });
    }

    if (!action && method === "PUT") {
      const body = validateMemberUpdateInput(await parseJsonBody(request));
      return jsonResponse(request, env, { success: true, data: await updateMember(env, authUser, memberId, body) });
    }

    if (!action && method === "DELETE") {
      return jsonResponse(request, env, { success: true, data: await deleteMember(env, authUser, memberId) });
    }

    if (action === "suspend" && method === "PATCH") {
      return jsonResponse(request, env, { success: true, data: await suspendMember(env, authUser, memberId) });
    }

    if (action === "payment" && method === "PATCH") {
      const body = await parseJsonBody(request);
      const paymentStatus = assertEnum(body.paymentStatus ?? body.payment_status, PAYMENT_STATUSES, "payment status");
      return jsonResponse(request, env, { success: true, data: await updatePayment(env, authUser, memberId, paymentStatus) });
    }

    if (action === "payments" && method === "GET") {
      return jsonResponse(request, env, { success: true, data: await listPaymentReceipts(env, authUser, memberId) });
    }

    if (action === "renewals" && method === "GET") {
      return jsonResponse(request, env, { success: true, data: await listRenewalHistory(env, authUser, memberId) });
    }

    if (action === "messages" && method === "GET") {
      return jsonResponse(request, env, { success: true, data: await getMemberNotificationHistory(env, authUser, memberId) });
    }

    if (action === "payments" && method === "POST") {
      const body = validatePaymentReceiptInput(await parseJsonBody(request));
      const payment = await createPaymentReceipt(env, authUser, memberId, body);
      schedulePaymentReceiptDispatch(ctx, env);
      return jsonResponse(request, env, { success: true, data: payment }, 201);
    }

    if (action === "renew" && method === "PATCH") {
      const body = validateRenewInput(await parseJsonBody(request));
      const member = await renewMember(
        env,
        authUser,
        memberId,
        body.membershipStart,
        body.membershipDue,
        body.feesAmount,
        body.planType,
        body.paymentStatus,
        body.partialPaidAmount,
        body.paymentMethod,
        body.idempotencyKey,
      );
      schedulePaymentReceiptDispatch(ctx, env);
      return jsonResponse(request, env, {
        success: true,
        data: member,
      });
    }
  }

  const attendanceMemberMatch = path.match(/^\/attendance\/([^/]+)$/);
  if (attendanceMemberMatch && method === "GET") {
    const memberId = assertUuid(attendanceMemberMatch[1], "member id");
    const month = url.searchParams.get("month") ?? undefined;
    return jsonResponse(request, env, { success: true, data: await listAttendance(env, authUser, memberId, month) });
  }

  if (path === "/attendance" && method === "POST") {
    const body = validateAttendanceInput(await parseJsonBody(request));
    return jsonResponse(request, env, { success: true, data: await createAttendance(env, authUser, body.memberId, body.visitDate, body.weightKg) }, 201);
  }

  const attendanceDeleteMatch = path.match(/^\/attendance\/([^/]+)$/);
  if (attendanceDeleteMatch && method === "DELETE") {
    const attendanceId = assertUuid(attendanceDeleteMatch[1], "attendance id");
    await deleteAttendance(env, authUser, attendanceId);
    return jsonResponse(request, env, { success: true, data: { message: "Deleted" } });
  }

  if (path === "/dashboard/stats" && method === "GET") {
    return jsonResponse(request, env, { success: true, data: await getDashboardStats(env, authUser) });
  }

  if (path === "/dashboard/payment-summary" && method === "GET") {
    const windows = {
      rangeStart: optionalDateParam(url, "rangeStart"),
      rangeEnd: optionalDateParam(url, "rangeEnd"),
      currentMonthStart: requiredDate(url.searchParams.get("currentMonthStart"), "current month start"),
      currentMonthEnd: requiredDate(url.searchParams.get("currentMonthEnd"), "current month end"),
      selectedMonthStart: optionalDateParam(url, "selectedMonthStart"),
      selectedMonthEnd: optionalDateParam(url, "selectedMonthEnd"),
    };
    if ((windows.rangeStart === null) !== (windows.rangeEnd === null) ||
      (windows.selectedMonthStart === null) !== (windows.selectedMonthEnd === null) ||
      windows.currentMonthStart >= windows.currentMonthEnd ||
      (windows.rangeStart && windows.rangeStart >= windows.rangeEnd) ||
      (windows.selectedMonthStart && windows.selectedMonthStart >= windows.selectedMonthEnd)) {
      throw new ApiError(400, "INVALID_PAYMENT_SUMMARY_WINDOW", "Payment summary dates are invalid");
    }
    return jsonResponse(request, env, { success: true, data: await getPaymentReceiptSummary(env, authUser, windows) });
  }

  if (path === "/sms/send" && method === "POST") {
    await applyRateLimit(request, env, "sms", 15 * 60 * 1000, 10);
    const body = validateSmsInput(await parseJsonBody(request));
    const member = await getMember(env, authUser, body.memberId);
    
    const settings = await getSystemSettings(env);
    const notificationSummary = getNotificationStatusSummary(settings, env);

    const sendSmsChannel = body.type === "both" || body.type === "sms";
    const sendWaChannel = body.type === "both" || body.type === "whatsapp";
    const results = [];

    const scopedSms = sendSmsChannel ? await workspaceSmsGate(env, workspaceOwnerId(authUser)) : null;
    if (sendSmsChannel && (notificationSummary.smsConfigured || scopedSms) && notificationSummary.smsEnabled) {
      try {
        const requestId = await sendSms(env, member.phone, body.message, null, workspaceOwnerId(authUser));
        results.push({ channel: "sms", status: "sent", requestId });
        await recordMessageEvent(env, workspaceOwnerId(authUser), member.id, "sms", "sent", requestId, null);
      } catch (error) {
        const outcome = error?.deliveryUnknown ? "unknown" : "failed";
        results.push({ channel: "sms", status: outcome, errorCode: error?.code ?? "SMS_SEND_FAILED" });
        await recordMessageEvent(env, workspaceOwnerId(authUser), member.id, "sms", outcome, null, error?.code ?? "SMS_SEND_FAILED");
      }
    } else if (sendSmsChannel) {
      results.push({ channel: "sms", status: "unavailable", errorCode: "SMS_NOT_CONFIGURED" });
      await recordMessageEvent(env, workspaceOwnerId(authUser), member.id, "sms", "failed", null, "SMS_NOT_CONFIGURED");
    }

    if (sendWaChannel && notificationSummary.whatsAppConfigured && notificationSummary.whatsappEnabled) {
      try {
        const requestId = await sendWhatsApp(env, member.phone, body.message);
        results.push({ channel: "whatsapp", status: "sent", requestId });
        await recordMessageEvent(env, workspaceOwnerId(authUser), member.id, "whatsapp", "sent", requestId, null);
      } catch (error) {
        const outcome = error?.deliveryUnknown ? "unknown" : "failed";
        results.push({ channel: "whatsapp", status: outcome, errorCode: error?.code ?? "WHATSAPP_SEND_FAILED" });
        await recordMessageEvent(env, workspaceOwnerId(authUser), member.id, "whatsapp", outcome, null, error?.code ?? "WHATSAPP_SEND_FAILED");
      }
    } else if (sendWaChannel) {
      results.push({ channel: "whatsapp", status: "unavailable", errorCode: "WHATSAPP_NOT_CONFIGURED" });
      await recordMessageEvent(env, workspaceOwnerId(authUser), member.id, "whatsapp", "failed", null, "WHATSAPP_NOT_CONFIGURED");
    }

    const sent = results.filter((result) => result.status === "sent");
    if (sent.length === 0) {
      throw new ApiError(503, "NOTIFICATIONS_NOT_CONFIGURED", "Neither SMS nor WhatsApp is configured or enabled for this type");
    }

    return jsonResponse(request, env, {
      success: true,
      data: {
        requestId: sent.at(-1)?.requestId ?? "sent",
        results,
        partial: results.some((result) => result.status !== "sent"),
      },
    });
  }

  if (path === "/notifications/summary" && method === "GET") {
    const summary = await supabaseJson(env, "/rpc/notification_delivery_summary_for_trainer", {
      method: "POST",
      body: JSON.stringify({ p_owner_user_id: workspaceOwnerId(authUser) }),
    });
    return jsonResponse(request, env, { success: true, data: summary ?? {} });
  }

  if (path === "/notifications/reminder-issues" && method === "GET") {
    const rows = await supabaseJson(env, "/rpc/list_notification_delivery_issues", {
      method: "POST",
      body: JSON.stringify({ p_owner_user_id: workspaceOwnerId(authUser) }),
    });
    const issues = (Array.isArray(rows) ? rows : []).map((row) => ({
      id: row.delivery_id,
      memberId: row.member_id,
      reminderType: row.reminder_type,
      channel: row.channel,
      scheduledFor: row.scheduled_for,
      status: row.status,
      attemptCount: row.attempt_count,
      nextAttemptAt: row.next_attempt_at,
      lastErrorCode: row.last_error_code ?? undefined,
      updatedAt: row.updated_at,
    }));
    return jsonResponse(request, env, { success: true, data: issues });
  }

  if (path === "/payment-claims" && method === "GET") {
    assertTrainerWorkspace(authUser);
    const rows = await supabaseJson(env, "/rpc/list_whatsapp_payment_claims", {
      method: "POST",
      body: JSON.stringify({ p_workspace_owner_user_id: workspaceOwnerId(authUser) }),
    });
    return jsonResponse(request, env, { success: true, data: (Array.isArray(rows) ? rows : []).map(mapPaymentClaim) });
  }

  const paymentClaimReviewMatch = path.match(/^\/payment-claims\/([^/]+)\/(approve|reject)$/);
  if (paymentClaimReviewMatch && method === "POST") {
    assertTrainerWorkspace(authUser);
    const claimId = assertUuid(paymentClaimReviewMatch[1], "payment claim id");
    const action = paymentClaimReviewMatch[2];
    const body = await parseJsonBody(request);
    const memberId = body.memberId ? assertUuid(body.memberId, "member id") : null;
    let amount = null;
    let paymentMethod = null;
    let paidOn = null;
    let receiptNo = null;
    if (action === "approve") {
      amount = parseClaimAmount(body.amount);
      paymentMethod = assertEnum(body.method, PAYMENT_METHODS, "payment method");
      paidOn = parseClaimDate(body.paidOn);
      receiptNo = generateReceiptNo();
    }
    const note = body.note === undefined ? null : parseClaimNote(body.note);
    let result;
    try {
      result = await supabaseJson(env, "/rpc/review_whatsapp_payment_claim", {
        method: "POST",
        body: JSON.stringify({
          p_workspace_owner_user_id: workspaceOwnerId(authUser),
          p_claim_id: claimId,
          p_reviewer_user_id: authUser.id,
          p_action: action,
          p_member_id: memberId,
          p_amount: amount,
          p_method: paymentMethod,
          p_paid_on: paidOn,
          p_receipt_no: receiptNo,
          p_note: note,
          p_today: action === "approve" ? isoDateInTimeZone() : null,
        }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("PAYMENT_CLAIM_NOT_FOUND")) throw new ApiError(404, "PAYMENT_CLAIM_NOT_FOUND", "Payment claim not found");
      if (message.includes("PAYMENT_CLAIM_ALREADY_REVIEWED")) throw new ApiError(409, "PAYMENT_CLAIM_ALREADY_REVIEWED", "This claim was already reviewed");
      if (message.includes("MEMBER_NOT_FOUND")) throw new ApiError(404, "MEMBER_NOT_FOUND", "Selected member was not found in this gym");
      if (message.includes("PAYMENT_ALREADY_SETTLED")) throw new ApiError(409, "PAYMENT_ALREADY_SETTLED", "This member has no remaining balance to collect");
      if (message.includes("PAYMENT_EXCEEDS_BALANCE")) {
        const balance = message.match(/₹([\d.]+)/)?.[1];
        throw new ApiError(400, "PAYMENT_EXCEEDS_BALANCE", balance ? `The verified amount is higher than the open balance of ₹${balance}` : "The verified amount is higher than the open balance");
      }
      if (message.includes("PAYMENT_DATE_IN_FUTURE")) throw new ApiError(400, "PAYMENT_DATE_IN_FUTURE", "Payment date can’t be in the future");
      throw error;
    }
    if (action === "approve") schedulePaymentReceiptDispatch(ctx, env);
    return jsonResponse(request, env, { success: true, data: result });
  }

  const reviewReminderIssueMatch = path.match(/^\/notifications\/reminder-issues\/([^/]+)\/review$/);
  if (reviewReminderIssueMatch && method === "POST") {
    const deliveryId = reviewReminderIssueMatch[1];
    if (!UUID_RE.test(deliveryId)) {
      throw new ApiError(400, "INVALID_DELIVERY_ID", "Reminder delivery ID is invalid");
    }
    const reviewed = await supabaseJson(env, "/rpc/review_notification_delivery_issue", {
      method: "POST",
      body: JSON.stringify({ p_owner_user_id: workspaceOwnerId(authUser), p_delivery_id: deliveryId }),
    });
    if (reviewed !== true) throw new ApiError(404, "DELIVERY_ISSUE_NOT_FOUND", "Reminder delivery update was not found");
    return jsonResponse(request, env, { success: true, data: { reviewed: true } });
  }

  if (path === "/sms/whatsapp-link" && method === "POST") {
    const body = validateSmsMemberInput(await parseJsonBody(request));
    const member = await getMember(env, authUser, body.memberId);
    const text = encodeURIComponent(`Hi ${member.name}, your Fitness World membership update is ready. - Fitness World`);
    return jsonResponse(request, env, { success: true, data: { url: `https://wa.me/91${member.phone}?text=${text}` } });
  }

  throw new ApiError(404, "NOT_FOUND", "Route not found");
}

async function handleScheduled(controller, env) {
  const startedAt = new Date().toISOString();
  try {
    if (controller.cron === "*/10 * * * *") {
      const [sent, ownerReports, receipts, trainerFollowups, , gatewayHealth] = await Promise.all([
        scheduledTask("reminders", () => runSmsReminder(env)),
        scheduledTask("owner_reports", () => runOwnerMonthlyReports(env)),
        scheduledTask("receipt_delivery", () => dispatchReceiptDeliveries(env)),
        scheduledTask("trainer_followups", () => runTrainerFollowups(env)),
        scheduledTask("keepalive", () => keepSupabaseAlive(env)),
        scheduledTask("gateway_health", () => monitorGatewayHealth(env)),
      ]);
      logInfo("scheduled_reminder_retry_complete", { startedAt, sent, ownerReports, receipts, trainerFollowups, gatewayHealth });
      return;
    }

    if (controller.cron === EXPIRY_CRON) {
      const expired = await runExpireStatus(env);
      logInfo("scheduled_expiry_complete", { startedAt, expired });
      return;
    }

    if (controller.cron === SMS_CRON) {
      const [sent, ownerReports, receipts, trainerFollowups] = await Promise.all([
        scheduledTask("reminders", () => runSmsReminder(env)),
        scheduledTask("owner_reports", () => runOwnerMonthlyReports(env)),
        scheduledTask("receipt_delivery", () => dispatchReceiptDeliveries(env)),
        scheduledTask("trainer_followups", () => runTrainerFollowups(env)),
      ]);
      logInfo("scheduled_sms_complete", { startedAt, sent, ownerReports, receipts, trainerFollowups });
      return;
    }

    const [expired, sent] = await Promise.all([runExpireStatus(env), runSmsReminder(env)]);
    logInfo("scheduled_maintenance_complete", { startedAt, expired, sent });
  } catch (error) {
    logError("scheduled_job_failed", error);
  }
}

async function scheduledTask(name, task) {
  try {
    return await task();
  } catch (error) {
    logError("scheduled_task_failed", error, { task: name });
    return 0;
  }
}

function schedulePaymentReceiptDispatch(ctx, env) {
  if (!ctx || typeof ctx.waitUntil !== "function") return;
  ctx.waitUntil(scheduledTask("receipt_delivery_after_payment", () => dispatchReceiptDeliveries(env)));
}

export function parseTrainerWhatsAppReply(text) {
  if (typeof text !== "string") return null;
  const match = /^FW\s+LINK\s+([a-f0-9]{16})$/i.exec(text.trim());
  return match ? { action: "link", code: match[1].toLowerCase() } : null;
}

async function receiveTrainerWhatsAppReply(env, body, ctx) {
  const reply = parseTrainerWhatsAppReply(body.message);
  const phone = typeof body.senderPhone === "string" ? normalizeTrainerWhatsAppPhone(body.senderPhone) : null;
  const receivedAt = typeof body.receivedAt === "string" ? new Date(body.receivedAt) : null;
  if (!reply || !phone || !receivedAt || !Number.isFinite(receivedAt.getTime())) return { accepted: false, reason: "invalid_trainer_command" };
  const result = await supabaseJson(env, "/rpc/apply_trainer_whatsapp_reply", {
    method: "POST",
    body: JSON.stringify({ p_phone: phone, p_action: reply.action, p_code: reply.code,
      p_amount: null, p_method: null, p_received_at: receivedAt.toISOString(),
      p_receipt_no: null }),
  });
  const acknowledgement = result === "linked" ? "Your trainer WhatsApp is verified. Daily fees lists are now on. Monthly reports follow your gym report setting."
    : null;
  if (acknowledgement && ctx?.waitUntil) ctx.waitUntil(scheduledTask("trainer_reply_acknowledgement", () =>
    sendWhatsApp(env, phone, `Fitness World: ${acknowledgement}`, `trainer-result-${reply.action}-${reply.code}`, "self_hosted")));
  return { accepted: result === "linked", result };
}

function normalizeTrainerWhatsAppPhone(value) {
  if (typeof value !== "string" || !/^[\d+ ()-]{10,20}$/.test(value.trim())) return null;
  const digits = value.replace(/\D/g, "");
  return /^(?:91)?[6-9]\d{9}$/.test(digits) ? `91${digits.slice(-10)}` : null;
}

function trainerFollowupsSite(env) {
  return env.GYMOS_PUBLIC_URL || "https://fitness-world-gymos.vercel.app";
}

async function configureTrainerFollowups(env, user, body, ctx) {
  const action = body?.action;
  if (!["read", "link", "daily", "unlink", "queue"].includes(action)) {
    throw new ApiError(400, "INVALID_FOLLOWUP_ACTION", "Choose a valid WhatsApp follow-up action.");
  }
  if (action === "daily" && typeof body.enabled !== "boolean") throw new ApiError(400, "INVALID_FOLLOWUP_SCHEDULE", "Choose on or off for the daily due list.");
  const phone = action === "link" ? normalizeTrainerWhatsAppPhone(body.phone) : null;
  if (action === "link" && !phone) throw new ApiError(400, "INVALID_TRAINER_PHONE", "Enter your Indian WhatsApp number.");
  const code = action === "link" ? Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, "0")).join("") : null;
  const status = getNotificationStatusSummary(await getSystemSettings(env), env);
  const sendingAvailable = status.whatsappEnabled && status.whatsAppConfigured && status.whatsappProvider === "self_hosted";
  let settings;
  try {
    settings = await supabaseJson(env, "/rpc/configure_trainer_whatsapp_followups", {
      method: "POST", body: JSON.stringify({ p_trainer: user.id, p_mode: action === "queue" ? "read" : action,
        p_phone: phone, p_code: code, p_daily: action === "daily" ? body.enabled : null }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("TRAINER_FOLLOWUP_WORKSPACE_REQUIRED")) throw new ApiError(403, "TRAINER_FOLLOWUP_WORKSPACE_REQUIRED", "Link this trainer account to the gym first.");
    if (message.includes("TRAINER_FOLLOWUP_LINK_REQUIRED")) throw new ApiError(409, "TRAINER_FOLLOWUP_LINK_REQUIRED", "Verify your personal WhatsApp number first.");
    if (message.includes("23505") || message.includes("trainer_whatsapp_followup_settings_phone_key")) {
      throw new ApiError(409, "TRAINER_PHONE_ALREADY_LINKED", "This phone is assigned to another trainer account.");
    }
    throw error;
  }
  let linkDelivered = false;
  if (code && sendingAvailable) {
    try {
      const result = await sendWhatsApp(env, phone,
        `Fitness World trainer setup. Reply to this message with:\nFW LINK ${code.toUpperCase()}\nThis code expires in 15 minutes. Linking enables your daily fees list. Only link if you requested this from your trainer account.`,
        `trainer-link-${code}`, "self_hosted");
      linkDelivered = result !== "skipped_disabled";
    } catch { /* Keep the manual code usable if delivery is unavailable. */ }
  }
  if (action !== "queue") return { ...settings, sendingAvailable, linkDelivered, ...(code ? { linkMessage: `FW LINK ${code.toUpperCase()}` } : {}) };
  if (!settings?.verified) throw new ApiError(409, "TRAINER_FOLLOWUP_LINK_REQUIRED", "Verify your personal WhatsApp number first.");
  if (!sendingAvailable) throw new ApiError(409, "TRAINER_FOLLOWUP_SENDING_PAUSED", "WhatsApp sending is paused or the gym gateway is unavailable.");
  const queued = await enqueueTrainerFollowups(env, user.id);
  if (ctx?.waitUntil) ctx.waitUntil(scheduledTask("trainer_followups_send", () => dispatchTrainerFollowups(env)));
  return { ...settings, sendingAvailable, queued: Number(queued ?? 0) };
}

async function enqueueTrainerFollowups(env, trainerId = null) {
  return supabaseJson(env, "/rpc/enqueue_trainer_whatsapp_followups", { method: "POST",
    body: JSON.stringify({ p_day: isoDateInTimeZone(), p_site: trainerFollowupsSite(env), p_trainer: trainerId }) });
}

export async function runTrainerFollowups(env, now = new Date()) {
  const status = getNotificationStatusSummary(await getSystemSettings(env), env);
  if (!status.whatsappEnabled || !status.whatsAppConfigured || status.whatsappProvider !== "self_hosted") return;
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hourCycle: "h23", hour: "2-digit" }).format(now));
  if (hour >= 9) await enqueueTrainerFollowups(env);
  await dispatchTrainerFollowups(env);
}

async function dispatchTrainerFollowups(env) {
  const rows = await supabaseJson(env, "/rpc/claim_trainer_whatsapp_followup_deliveries", { method: "POST", body: "{}" });
  for (const row of Array.isArray(rows) ? rows : []) {
    let status = "sent";
    try {
      if (await sendWhatsApp(env, row.phone, row.content, row.id, "self_hosted") === "skipped_disabled") status = "pending";
    } catch (error) {
      status = error?.deliveryUnknown ? "unknown" : error?.deliveryRetryable ? "pending" : "failed";
    }
    await supabaseJson(env, "/rpc/finish_trainer_whatsapp_followup_delivery", { method: "POST",
      body: JSON.stringify({ p_id: row.id, p_lease: row.lease_token, p_status: status }) });
  }
}

export async function dispatchReceiptDeliveries(env) {
  const settings = await getSystemSettings(env);
  const status = getNotificationStatusSummary(settings, env);
  let sent = 0;
  if (status.whatsappEnabled && resolveWhatsappProvider(settings, env) === "self_hosted") {
    const deliveries = await supabaseJson(env, "/rpc/claim_payment_receipt_deliveries", {
      method: "POST",
      body: JSON.stringify({ p_limit: 5 }),
    });
    for (const delivery of Array.isArray(deliveries) ? deliveries : []) {
      let outcome = "sent";
      let requestId = null;
      let errorCode = null;
      try {
        const rows = await supabaseJson(env, `/payment_receipt_deliveries?receipt_id=eq.${encodeURIComponent(delivery.delivery_id)}&select=receipt_document`);
        if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Receipt delivery row is missing");
        requestId = await sendWhatsApp(env, delivery.recipient_phone, delivery.message_body, delivery.delivery_id,
          "self_hosted", rows[0].receipt_document);
        if (requestId === "skipped_disabled") {
          requestId = null;
          outcome = "pending";
          errorCode = "WHATSAPP_DISABLED";
        }
      } catch (error) {
        outcome = error?.deliveryUnknown ? "unknown" : error?.deliveryRetryable ? "pending" : "failed";
        errorCode = error instanceof ApiError ? error.code : "WHATSAPP_RECEIPT_SEND_FAILED";
      }
      try {
        const finished = await supabaseJson(env, "/rpc/finish_payment_receipt_delivery", {
          method: "POST",
          body: JSON.stringify({
            p_delivery_id: delivery.delivery_id,
            p_lease_token: delivery.lease_token,
            p_status: outcome,
            p_provider_request_id: requestId,
            p_error_code: errorCode,
          }),
        });
        if (finished && outcome === "sent") sent += 1;
      } catch (error) {
        logError("receipt_delivery_status_failed", error, { deliveryId: delivery.delivery_id });
      }
    }
  }

  return sent;
}

export async function dispatchReceiptChannelDeliveries(env, channels) {
  const allowed = Array.isArray(channels) ? [...new Set(channels.filter((channel) => channel === "email" || channel === "sms"))] : [];
  if (!allowed.length) return 0;
  const deliveries = await supabaseJson(env, "/rpc/claim_payment_receipt_channel_deliveries", {
    method: "POST",
    body: JSON.stringify({ p_limit: 10, p_channels: allowed }),
  });
  let sent = 0;
  for (const delivery of Array.isArray(deliveries) ? deliveries : []) {
    let outcome = "sent";
    let requestId = null;
    let errorCode = null;
    try {
      requestId = delivery.channel === "email"
        ? await sendMemberReceiptEmail(env, delivery.recipient, delivery.subject, delivery.message_body, delivery.delivery_id)
        : await sendSms(env, delivery.recipient, delivery.message_body, delivery.delivery_id,
          (await supabaseJson(env, `/payment_receipt_channel_deliveries?select=owner_user_id&delivery_id=eq.${encodeURIComponent(delivery.delivery_id)}&limit=1`))?.[0]?.owner_user_id);
      if (requestId === "skipped_disabled") {
        requestId = null;
        outcome = "pending";
        errorCode = delivery.channel === "email" ? "EMAIL_DELIVERY_DISABLED" : "SMS_DISABLED";
      }
    } catch (error) {
      outcome = error?.deliveryUnknown ? "unknown" : error?.deliveryRetryable ? "pending" : "failed";
      errorCode = error instanceof ApiError ? error.code : delivery.channel === "email" ? "EMAIL_RECEIPT_SEND_FAILED" : "SMS_RECEIPT_SEND_FAILED";
    }
    try {
      const finished = await supabaseJson(env, "/rpc/finish_payment_receipt_channel_delivery", {
        method: "POST",
        body: JSON.stringify({
          p_delivery_id: delivery.delivery_id,
          p_lease_token: delivery.lease_token,
          p_status: outcome,
          p_provider_request_id: requestId,
          p_error_code: errorCode,
        }),
      });
      if (finished && outcome === "sent") sent += 1;
    } catch (error) {
      logError("receipt_channel_delivery_status_failed", error, { deliveryId: delivery.delivery_id, channel: delivery.channel });
    }
  }
  return sent;
}

async function sendMemberReceiptEmail(env, recipient, subject, content, deliveryId) {
  if (!env.RESEND_API_KEY || !env.OWNER_REPORT_FROM_EMAIL) {
    const error = new ApiError(503, "RECEIPT_EMAIL_NOT_CONFIGURED", "Email receipts need a Resend key and verified sender address.");
    error.deliveryRetryable = Boolean(deliveryId);
    throw error;
  }
  const deliveries = await supabaseJson(env,
    `/payment_receipt_channel_deliveries?select=receipt_id,member_id,owner_user_id&delivery_id=eq.${encodeURIComponent(deliveryId)}&channel=eq.email&recipient=eq.${encodeURIComponent(recipient)}&limit=1`);
  const delivery = deliveries?.[0];
  if (!delivery) throw new ApiError(409, "RECEIPT_DELIVERY_NOT_FOUND", "Receipt delivery is unavailable.");
  const receipts = await supabaseJson(env,
    `/payment_receipts?select=receipt_no,amount,paid_on,method&owner_user_id=eq.${encodeURIComponent(delivery.owner_user_id)}&id=eq.${encodeURIComponent(delivery.receipt_id)}&limit=1`);
  const members = await supabaseJson(env,
    `/members?select=reg_no&owner_user_id=eq.${encodeURIComponent(delivery.owner_user_id)}&id=eq.${encodeURIComponent(delivery.member_id)}&status=neq.Deleted&limit=1`);
  const receipt = validateReceiptDocument({
    receiptNo: receipts?.[0]?.receipt_no,
    memberCode: members?.[0]?.reg_no,
    amount: Number(receipts?.[0]?.amount).toFixed(2),
    paidOn: receipts?.[0]?.paid_on,
    method: receipts?.[0]?.method,
  });
  if (!receipt) throw new ApiError(409, "RECEIPT_DOCUMENT_UNAVAILABLE", "Receipt PDF could not be prepared.");
  const document = await renderReceiptPdf(receipt);
  let response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `fitness-world-payment-receipt-${deliveryId}`,
      },
      body: JSON.stringify({
        from: env.OWNER_REPORT_FROM_EMAIL, to: [recipient], subject, text: content,
        attachments: [{ filename: `Fitness-World-${receipt.receiptNo.replace(/\//g, "-")}.pdf`, content: document.toString("base64") }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    const error = new ApiError(503, "RECEIPT_EMAIL_RESULT_UNKNOWN", "Email provider did not return a delivery result.");
    error.deliveryUnknown = true;
    throw error;
  }
  const payload = await safeJson(response);
  if (!response.ok) {
    const error = new ApiError(response.status === 429 || response.status >= 500 ? 503 : 502, "RECEIPT_EMAIL_REJECTED", "Email provider rejected the receipt.");
    error.deliveryRetryable = response.status === 429 || response.status >= 500;
    throw error;
  }
  return payload.id ?? "sent";
}

function indiaDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

export function currentMonthStartInIndia(date = new Date()) {
  const values = indiaDateParts(date);
  if (!values.year || !values.month) return null;
  return `${values.year}-${values.month}-01`;
}

export function monthlyOwnerReportPeriodStart(date = new Date()) {
  const values = indiaDateParts(date);
  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);
  const hour = Number(values.hour);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day) || !Number.isFinite(hour)) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day === lastDay && hour >= 9 ? `${values.year}-${values.month}-01` : null;
}

export function isOwnerMonthlyReportDue(periodStart, date = new Date()) {
  if (typeof periodStart !== "string" || !/^\d{4}-\d{2}-01$/.test(periodStart)) return false;
  const currentPeriod = currentMonthStartInIndia(date);
  if (!currentPeriod) return false;
  if (periodStart < currentPeriod) return true;
  if (periodStart > currentPeriod || !monthlyOwnerReportPeriodStart(date)) return false;
  return periodStart === currentPeriod;
}

function nextReportPeriodStart(periodStart) {
  const [year, month] = periodStart.split("-").map(Number);
  const next = new Date(Date.UTC(year, month, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

async function runOwnerMonthlyReports(env) {
  const currentPeriod = currentMonthStartInIndia();
  if (!currentPeriod) return 0;

  let settingsRows;
  try {
    settingsRows = await supabaseJsonAll(env, "/gym_owner_report_settings?monthly_report_enabled=eq.true&select=workspace_owner_user_id,email_enabled,whatsapp_enabled,whatsapp_recipient,next_report_period_start");
  } catch (error) {
    logWarn("owner_monthly_reports_not_ready", { errorCode: error instanceof ApiError ? error.code : "REPORT_SETTINGS_UNAVAILABLE" });
    return 0;
  }
  if (!settingsRows.length) return 0;

  for (const settings of settingsRows) {
    const workspaceOwnerUserId = settings.workspace_owner_user_id;
    const periodStart = settings.next_report_period_start || currentPeriod;
    if (!isOwnerMonthlyReportDue(periodStart)) continue;
    const verifiedRecipients = await listVerifiedTrainerWhatsAppPhones(env, workspaceOwnerUserId);
    if (!verifiedRecipients.length) continue;
    let snapshot;
    try {
      snapshot = await supabaseJson(env, "/rpc/create_owner_monthly_report_snapshot", {
        method: "POST",
        body: JSON.stringify({ p_workspace_owner_user_id: workspaceOwnerUserId, p_period_start: periodStart }),
      });
    } catch (error) {
      logError("owner_monthly_report_snapshot_failed", error, { workspaceOwnerUserId, periodStart });
      continue;
    }
    const reportId = snapshot?.id;
    const payload = snapshot?.payload;
    if (!reportId || !payload) continue;

    let queuedDeliveries = 0;
    let enqueueFailed = false;
    if (settings.whatsapp_enabled) {
      try {
        const messages = buildOwnerReportWhatsAppMessages(payload);
        const recipients = verifiedRecipients;
        if (!recipients.length) enqueueFailed = true;
        for (const recipient of recipients) {
          for (let index = 0; index < messages.length; index += 1) {
            await enqueueOwnerReportDelivery(env, reportId, workspaceOwnerUserId, "whatsapp", recipient, index + 1, messages[index]);
            queuedDeliveries += 1;
          }
        }
      } catch (error) {
        enqueueFailed = true;
        logError("owner_monthly_report_whatsapp_enqueue_failed", error, { workspaceOwnerUserId, periodStart });
      }
    }

    if (queuedDeliveries > 0 && !enqueueFailed) {
      try {
        await supabaseJson(env, `/gym_owner_report_settings?workspace_owner_user_id=eq.${encodeURIComponent(workspaceOwnerUserId)}&next_report_period_start=eq.${encodeURIComponent(periodStart)}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ next_report_period_start: nextReportPeriodStart(periodStart), updated_at: new Date().toISOString() }),
        });
      } catch (error) {
        logError("owner_monthly_report_period_advance_failed", error, { workspaceOwnerUserId, periodStart });
      }
    }
  }

  return dispatchOwnerReportDeliveries(env);
}

async function enqueueOwnerReportDelivery(env, reportId, workspaceOwnerUserId, channel, recipient, segmentNumber, content) {
  return supabaseJson(env, "/rpc/enqueue_owner_report_delivery", {
    method: "POST",
    body: JSON.stringify({
      p_report_id: reportId,
      p_workspace_owner_user_id: workspaceOwnerUserId,
      p_channel: channel,
      p_recipient: recipient,
      p_segment_number: segmentNumber,
      p_content: content,
    }),
  });
}

async function dispatchOwnerReportDeliveries(env) {
  const availableChannels = [];
  const notificationSettings = await getSystemSettings(env);
  const notificationChannels = getNotificationStatusSummary(notificationSettings, env);
  if (notificationChannels.whatsappEnabled && notificationChannels.whatsAppConfigured) availableChannels.push("whatsapp");
  if (!availableChannels.length) return 0;

  const deliveries = await supabaseJson(env, "/rpc/claim_due_owner_report_deliveries", {
    method: "POST",
    body: JSON.stringify({ p_limit: 20, p_channels: availableChannels }),
  });
  if (!Array.isArray(deliveries)) return 0;
  let sent = 0;
  for (const delivery of deliveries) {
    let outcome = "failed";
    let requestId = null;
    let errorCode = null;
    let retryable = false;
    try {
      if (delivery.channel === "whatsapp") {
        requestId = await sendWhatsApp(env, delivery.recipient, delivery.content, delivery.delivery_id);
        if (requestId === "skipped_disabled") {
          const error = new ApiError(503, "WHATSAPP_DISABLED", "WhatsApp is disabled for owner reports");
          error.deliveryRetryable = true;
          throw error;
        }
      } else if (delivery.channel === "email") {
        requestId = await sendOwnerReportEmail(env, delivery.recipient, delivery.content, delivery.delivery_id);
      } else {
        throw new ApiError(400, "INVALID_OWNER_REPORT_CHANNEL", "Unsupported owner report channel");
      }
      outcome = "sent";
      sent += 1;
    } catch (error) {
      errorCode = error instanceof ApiError ? error.code : "OWNER_REPORT_DELIVERY_FAILED";
      retryable = error?.deliveryRetryable === true;
      outcome = error?.deliveryUnknown === true ? "unknown" : "failed";
      logWarn("owner_report_delivery_failed", {
        deliveryId: delivery.delivery_id,
        channel: delivery.channel,
        errorCode,
        retryable,
        outcome,
      });
    }

    try {
      await supabaseJson(env, "/rpc/finish_owner_report_delivery", {
        method: "POST",
        body: JSON.stringify({
          p_delivery_id: delivery.delivery_id,
          p_lease_token: delivery.lease_token,
          p_outcome: outcome,
          p_provider_request_id: requestId,
          p_error_code: errorCode,
          p_retryable: retryable,
        }),
      });
    } catch (error) {
      logError("owner_report_delivery_finish_failed", error, { deliveryId: delivery.delivery_id });
    }
  }
  return sent;
}

async function sendOwnerReportEmail(env, recipient, content, deliveryId) {
  if (!env.RESEND_API_KEY || !env.OWNER_REPORT_FROM_EMAIL) {
    const error = new ApiError(503, "OWNER_REPORT_EMAIL_NOT_CONFIGURED", "Configure Resend and a verified sender before enabling owner report email.");
    error.deliveryRetryable = Boolean(deliveryId);
    throw error;
  }
  const period = content.match(/^Report period: (.+)$/m)?.[1] ?? "Monthly";
  let response;
  try {
    response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `fitness-world-monthly-report-${deliveryId}`,
      },
      body: JSON.stringify({
        from: env.OWNER_REPORT_FROM_EMAIL,
        to: [recipient],
        subject: `Fitness World monthly payment report · ${period}`,
        text: content,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    const error = new ApiError(503, "OWNER_REPORT_EMAIL_TIMEOUT", "Email provider did not return a delivery result");
    error.deliveryRetryable = true;
    throw error;
  }
  const payload = await safeJson(response);
  if (!response.ok) {
    const error = new ApiError(response.status >= 500 || response.status === 429 ? 503 : 502, "OWNER_REPORT_EMAIL_REJECTED", "Email provider rejected the owner report");
    error.deliveryRetryable = response.status >= 500 || response.status === 429;
    throw error;
  }
  return payload?.id ?? "sent";
}

function buildOwnerReportEmailText(report) {
  const lines = [
    "Fitness World · Monthly payment report",
    `Report period: ${report.periodStart} to ${report.periodEnd}`,
    `Generated: ${report.generatedAt}`,
    "",
    `Active members: ${Number(report.activeMemberCount ?? 0)}`,
    `Members with no balance: ${Number(report.paidMemberCount ?? 0)}`,
    `Members with balance due: ${Number(report.openBalanceMemberCount ?? 0)}`,
    `Total balance due: ${formatInr(report.openBalanceAmount)}`,
    `Collected this month: ${formatInr(report.periodCollectedAmount)} across ${Number(report.periodReceiptCount ?? 0)} receipts`,
    "",
    `CURRENTLY SETTLED (${Number(report.paidMemberCount ?? 0)})`,
  ];
  const paidMembers = Array.isArray(report.paidMembers) ? report.paidMembers : [];
  if (paidMembers.length) {
    for (const member of paidMembers) lines.push(`${safeReportText(member.regNo)} · ${safeReportText(member.name)} · ${safeReportText(member.status)} · ${safeReportText(member.planType)} · due ${safeReportText(member.membershipDue)}`);
  } else lines.push("No settled member records.");
  lines.push("", `OPEN BALANCES (${Number(report.openBalanceMemberCount ?? 0)})`);
  const openMembers = Array.isArray(report.openBalanceMembers) ? report.openBalanceMembers : [];
  if (openMembers.length) {
    for (const member of openMembers) lines.push(`${safeReportText(member.regNo)} · ${safeReportText(member.name)} · balance ${formatInr(member.balanceAmount)} · plan due ${safeReportText(member.membershipDue)}`);
  } else lines.push("No open balances.");
  lines.push("", "PAYMENTS RECEIVED DURING THIS MONTH");
  const receipts = Array.isArray(report.periodReceipts) ? report.periodReceipts : [];
  if (receipts.length) {
    for (const receipt of receipts) lines.push(`${safeReportText(receipt.paidOn)} · ${safeReportText(receipt.memberRegNo)} · ${safeReportText(receipt.memberName)} · ${formatInr(receipt.amount)} · ${safeReportText(receipt.method)} · ${safeReportText(receipt.receiptNo)}`);
  } else lines.push("No receipts were recorded during this period.");
  lines.push("", "Amounts come from GymOS receipt records. Verify external cash/UPI transfers before recording a receipt.");
  return lines.join("\n");
}

function buildOwnerReportWhatsAppMessages(report) {
  const lines = [
    "FITNESS WORLD · MONTHLY REPORT",
    `Period: ${report.periodStart} to ${report.periodEnd}`,
    `Collected: ${formatInr(report.periodCollectedAmount)} · ${Number(report.periodReceiptCount ?? 0)} receipts`,
    `Settled: ${Number(report.paidMemberCount ?? 0)} · Balance due: ${Number(report.openBalanceMemberCount ?? 0)} members / ${formatInr(report.openBalanceAmount)}`,
    "",
    `SETTLED (${Number(report.paidMemberCount ?? 0)})`,
  ];
  const paidMembers = Array.isArray(report.paidMembers) ? report.paidMembers : [];
  if (paidMembers.length) {
    for (const member of paidMembers) lines.push(`${safeReportText(member.regNo)} · ${safeReportText(member.name)} · ${safeReportText(member.status)}`);
  } else lines.push("No settled member records.");
  lines.push("", `BALANCE DUE (${Number(report.openBalanceMemberCount ?? 0)})`);
  const openMembers = Array.isArray(report.openBalanceMembers) ? report.openBalanceMembers : [];
  if (openMembers.length) {
    for (const member of openMembers) lines.push(`${safeReportText(member.regNo)} · ${safeReportText(member.name)} · ${formatInr(member.balanceAmount)} · due ${safeReportText(member.membershipDue)}`);
  } else lines.push("No open balances.");
  const chunks = [];
  let current = "";
  for (const line of lines) {
    if ((current ? current.length + 1 : 0) + line.length > 3300 && current) {
      chunks.push(current);
      current = line;
    } else current += `${current ? "\n" : ""}${line}`;
  }
  if (current) chunks.push(current);
  const total = chunks.length;
  return chunks.map((chunk, index) => `${chunk}\n\nPart ${index + 1}/${total}`);
}

function safeReportText(value) {
  return String(value ?? "—").replace(/[\r\n\t]+/g, " ").slice(0, 160);
}

function formatInr(value) {
  const amount = Number(value ?? 0);
  return `₹${Number.isFinite(amount) ? amount.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "0"}`;
}

function normalizeApiPath(pathname) {
  const trimmed = pathname.replace(/\/+$/, "") || "/";
  if (trimmed === "/api") {
    return "/";
  }
  return trimmed.startsWith("/api/") ? trimmed.slice(4) : trimmed;
}

function resolveWhatsappProvider(settings = {}, env = {}, fallbackToNone = false) {
  if (settings.whatsapp_provider) return settings.whatsapp_provider;
  if (env.WHATSAPP_INSTANCE_ID === "self_hosted") return "self_hosted";
  if (env.WHATSAPP_INSTANCE_ID) return "ultramsg";
  if (resolveWaGatewayUrl(settings, env) || resolveWaGatewayToken(settings, env)) return "self_hosted";
  return fallbackToNone ? "none" : "self_hosted";
}

function getNotificationStatusSummary(settings = {}, env = {}) {
  const smsgateUsername = settings.smsgate_username || env.SMSGATE_USERNAME;
  const smsgatePassword = settings.smsgate_password || env.SMSGATE_PASSWORD;
  const smsgateDeviceId = settings.smsgate_device_id || env.SMSGATE_DEVICE_ID;
  const fast2SmsKey = settings.fast2sms_api_key || env.FAST2SMS_API_KEY;
  const twilioSid = settings.twilio_account_sid || env.TWILIO_ACCOUNT_SID;
  const twilioToken = settings.twilio_auth_token || env.TWILIO_AUTH_TOKEN;
  const twilioFrom = settings.twilio_from_number || env.TWILIO_FROM_NUMBER;
  const waInstanceId = settings.whatsapp_instance_id || env.WHATSAPP_INSTANCE_ID;
  const waToken = settings.whatsapp_token || env.WHATSAPP_TOKEN;
  const waGatewayUrl = resolveWaGatewayUrl(settings, env);
  const waGatewayToken = resolveWaGatewayToken(settings, env);

  const smsEnabled = settings.sms_enabled !== "false";
  const whatsappEnabled = settings.whatsapp_enabled !== "false";
  const whatsappProvider = resolveWhatsappProvider(settings, env);
  const smsProvider = settings.sms_provider || "fast2sms";
  const smsConfigured = Boolean(smsProvider === "smsgate" ? smsgateUsername && smsgatePassword && smsgateDeviceId :
    smsProvider === "twilio" ? twilioSid && twilioToken && twilioFrom : fast2SmsKey);
  const whatsAppConfigured = Boolean(
    (whatsappProvider === "ultramsg" && waInstanceId && waToken) ||
    (whatsappProvider === "self_hosted" && waGatewayUrl && waGatewayToken)
  );

  return {
    smsEnabled,
    smsConfigured,
    smsAutoPaused: settings.sms_auto_reminder_paused === "true",
    whatsappEnabled,
    whatsAppConfigured,
    whatsappAutoPaused: settings.whatsapp_auto_reminder_paused === "true",
    whatsappProvider,
  };
}

function resolveWaGatewayUrl(settings = {}, env = {}) {
  const configured = (settings.whatsapp_gateway_url || env.WHATSAPP_GATEWAY_URL || "").trim();
  if (!configured) return "";

  let url;
  try {
    url = new URL(configured);
  } catch {
    return "";
  }

  const hostname = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    !hostname ||
    url.username ||
    url.password ||
    (url.pathname !== "" && url.pathname !== "/") ||
    url.search ||
    url.hash ||
    hostname === "railway.app" ||
    hostname.endsWith(".railway.app") ||
    hostname === "gymos-whatsapp-gateway.onrender.com"
  ) {
    return "";
  }

  return url.origin;
}

function resolveWaGatewayToken(settings = {}, env = {}) {
  return settings.whatsapp_gateway_token || env.WHATSAPP_GATEWAY_TOKEN || "";
}

async function parseJsonBody(request) {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > 1_000_000) {
    throw new ApiError(413, "BODY_TOO_LARGE", "Request body is too large");
  }

  try {
    return await request.json();
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
}

async function parseJsonBodyLimited(request, maxBytes) {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > maxBytes) throw new ApiError(413, "BODY_TOO_LARGE", "Request body is too large");
  if (!request.body) throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new ApiError(413, "BODY_TOO_LARGE", "Request body is too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(body));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
}

async function authenticateTrainer(request, env) {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!token) {
    throw new ApiError(401, "UNAUTHORIZED", "Missing bearer token");
  }

  const key = supabasePublishableKey(env);
  const response = await fetch(`${supabaseUrl(env)}/auth/v1/user`, {
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    throw new ApiError(401, "UNAUTHORIZED", "Invalid or expired session");
  }

  const user = await response.json();
  assertTrainerAllowed(env, user);
  if (roleFromUser(user) === "developer") return { ...user, workspaceOwnerId: user.id, workspaceLinked: false };
  const sharedOwner = await findTrainerWorkspaceOwnerId(env, user.id);
  return { ...user, workspaceOwnerId: sharedOwner ?? user.id, workspaceLinked: Boolean(sharedOwner) && explicitRoleFromUser(user) === "trainer" };
}

async function resolveTrainerWorkspaceOwnerId(env, userId) {
  return await findTrainerWorkspaceOwnerId(env, userId) ?? userId;
}

async function findTrainerWorkspaceOwnerId(env, userId) {
  try {
    const memberships = await supabaseJson(
      env,
      `/trainer_workspace_members?select=workspace_owner_user_id&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
    );
    return memberships?.[0]?.workspace_owner_user_id ?? null;
  } catch (error) {
    logWarn("trainer_workspace_resolution_failed", {
      userId,
      errorCode: error instanceof ApiError ? error.code : "WORKSPACE_LOOKUP_FAILED",
    });
    throw new ApiError(503, "WORKSPACE_UNAVAILABLE", "The shared gym workspace could not be loaded. Please try again shortly.");
  }
}

async function loginTrainer(env, body) {
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email.includes("@") || password.length < 6) {
    throw new ApiError(400, "INVALID_LOGIN", "Email and password are required");
  }

  const key = supabasePublishableKey(env);
  const response = await fetch(`${supabaseUrl(env)}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      apikey: key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, password }),
  });

  const payload = await safeJson(response);
  if (!response.ok || !payload?.access_token || !payload?.user) {
    throw new ApiError(401, "LOGIN_FAILED", payload?.msg ?? payload?.message ?? "Unable to sign in");
  }
  assertTrainerAllowed(env, payload.user);

  return {
    token: payload.access_token,
    trainer: trainerFromUser(payload.user),
  };
}

function trainerFromUser(user) {
  const metadata = user.user_metadata ?? {};
  const role = roleFromUser(user);
  return {
    id: user.id,
    name: typeof metadata.name === "string" && metadata.name.trim() ? metadata.name.trim() : user.email?.split("@")[0] ?? "Fitness World Trainer",
    email: user.email ?? "",
    role,
    avatar: typeof metadata.avatar === "string" && metadata.avatar.trim() ? metadata.avatar.trim() : undefined,
  };
}

function assertTrainerAllowed(env, user) {
  const email = normalizeEmail(user?.email);
  const role = explicitRoleFromUser(user);
  if (!email || (!allowedTrainerEmails(env).has(email) && role !== "developer" && role !== "trainer")) {
    throw new ApiError(403, "TRAINER_NOT_ALLOWED", "This trainer account is not allowed to access GymOS");
  }
}

function roleFromUser(user) {
  return explicitRoleFromUser(user) ?? "trainer";
}

function explicitRoleFromUser(user) {
  // Only server-managed app_metadata can grant a role. user_metadata is user-editable.
  const role = user?.app_metadata?.role;
  return role === "developer" || role === "trainer" ? role : undefined;
}

function assertDeveloper(user) {
  if (roleFromUser(user) !== "developer") {
    throw new ApiError(403, "DEVELOPER_ONLY", "Developer console access is required");
  }
}

function assertTrainerWorkspace(user) {
  if (roleFromUser(user) === "developer") {
    throw new ApiError(403, "TRAINER_WORKSPACE_ONLY", "Developer accounts use the system dashboard, not gym member data");
  }
}

function ownerFilter(user) {
  return `eq.${workspaceOwnerId(user)}`;
}

export function workspaceOwnerId(user) {
  return user?.workspaceOwnerId ?? user?.id;
}

async function getTrainerWorkspace(env) {
  const accounts = (await listAllTrainerAccounts(env)).filter((account) => account.role === "trainer");
  if (!accounts.length) return { members: [], primaryOwnerUserId: null };
  const userIds = new Set(accounts.map((account) => account.id));
  const rows = await listWorkspaceMemberships(env);
  const members = rows
    .filter((row) => userIds.has(row.user_id))
    .map((row) => ({ userId: row.user_id, workspaceOwnerUserId: row.workspace_owner_user_id }));
  const linked = members.find((member) => member.userId !== member.workspaceOwnerUserId);
  return {
    members,
    primaryOwnerUserId: linked?.workspaceOwnerUserId ?? null,
  };
}

async function listWorkspaceMemberships(env) {
  return supabaseJsonAll(env, "/trainer_workspace_members?select=user_id,workspace_owner_user_id");
}

function gymReminderProviderReady(status, channel) {
  return channel === "sms"
    ? status.smsEnabled && status.smsConfigured && !status.smsAutoPaused
    : status.whatsappEnabled && status.whatsAppConfigured && !status.whatsappAutoPaused;
}

async function getTrainerWorkspaceSettings(env, user) {
  if (!user.workspaceLinked) return { linked: false, trainerEmails: [], primary: false };
  const owner = workspaceOwnerId(user);
  const [rows, trainerEmails, providerSettings] = await Promise.all([
    supabaseJson(env, `/gym_reminder_preferences?workspace_owner_user_id=eq.${encodeURIComponent(owner)}&select=sms_paused,whatsapp_paused&limit=1`),
    listOwnerEmailsForWorkspace(env, owner),
    getSystemSettings(env),
  ]);
  const status = getNotificationStatusSummary(providerSettings, env);
  const scopedSms = await supabaseJson(env, `/gym_smsgate_settings?select=workspace_owner_user_id&workspace_owner_user_id=eq.${encodeURIComponent(owner)}&limit=1`);
  if (scopedSms?.length) status.smsConfigured = true;
  const row = rows?.[0];
  return { linked: true, primary: user.id === owner, trainerEmails,
    channelSettings: {
      sms: { paused: row?.sms_paused === true, providerReady: gymReminderProviderReady(status, "sms") },
      whatsapp: { paused: row?.whatsapp_paused === true, providerReady: gymReminderProviderReady(status, "whatsapp") },
    },
    emailReceiptsConfigured: false,
    whatsappReceiptsConfigured: status.whatsappEnabled && status.whatsAppConfigured && status.whatsappProvider === "self_hosted",
  };
}

async function linkTrainerWorkspace(env, primaryOwnerUserId, secondaryOwnerUserId) {
  if (primaryOwnerUserId === secondaryOwnerUserId) {
    throw new ApiError(400, "TWO_DIFFERENT_OWNER_ACCOUNTS_REQUIRED", "Choose two different owner accounts.");
  }
  const trainers = (await listAllTrainerAccounts(env)).filter((account) => account.role === "trainer");
  if (!trainers.some((account) => account.id === primaryOwnerUserId) ||
      !trainers.some((account) => account.id === secondaryOwnerUserId)) {
    throw new ApiError(409, "TRAINER_ACCOUNTS_REQUIRED", "Choose two trainer accounts to link their gym workspace.");
  }
  const memberships = await listWorkspaceMemberships(env);
  const primary = memberships.find((row) => row.user_id === primaryOwnerUserId);
  if (primary?.workspace_owner_user_id === primaryOwnerUserId) {
    try {
      const data = await supabaseJson(env, "/rpc/attach_trainer_to_gym", { method: "POST",
        body: JSON.stringify({ p_owner: primaryOwnerUserId, p_trainer: secondaryOwnerUserId }) });
      return { ...data, members: 0, receipts: 0, renewals: 0, gymClosures: 0, consentEvents: 0,
        notificationDeliveries: 0, messageEvents: 0 };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("TRAINER_OWNS_ANOTHER_WORKSPACE")) throw new ApiError(409, "TRAINER_OWNS_ANOTHER_WORKSPACE", "This trainer already owns data in a separate workspace. Review those records before combining access.");
      if (message.includes("ACCOUNT_LIMIT_REACHED")) throw new ApiError(409, "ACCOUNT_LIMIT_REACHED", "This gym already has three linked trainers.");
      throw error;
    }
  }
  if (memberships.length) throw new ApiError(409, "PRIMARY_ACCOUNT_REQUIRED", "Choose the existing primary gym account to add a trainer.");
  const result = await supabaseJson(env, "/rpc/link_fitness_world_owner_accounts", {
    method: "POST",
    body: JSON.stringify({
      p_primary_owner_user_id: primaryOwnerUserId,
      p_secondary_owner_user_id: secondaryOwnerUserId,
    }),
  });
  logInfo("trainer_workspace_linked", {
    workspaceOwnerUserId: primaryOwnerUserId,
    ownerAccountCount: 2,
    movedMembers: Number(result?.members ?? 0),
  });
  return result;
}

export async function handleGatewayWhatsAppAlerts(env, settings, state, status) {
  const developerPhone = normalizeTrainerWhatsAppPhone(settings.developer_alert_whatsapp);
  if (!developerPhone) return;
  if (state?.active_incident_id) {
    await supabaseJson(env, "/gateway_whatsapp_alerts?on_conflict=incident_id,recipient_phone", {
      method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify({ incident_id: state.active_incident_id, recipient_phone: developerPhone,
        incident_status: status }),
    });
  }
  // The same disconnected sender cannot deliver an outage message. Preserve it until recovery.
  if (status !== "connected") return;
  const pending = await supabaseJson(env, "/gateway_whatsapp_alerts?status=eq.pending&select=id,recipient_phone,incident_status,created_at&order=created_at.asc&limit=5");
  for (const row of pending ?? []) {
    try {
      const result = await sendWhatsApp(env, row.recipient_phone,
        `Fitness World service alert: the gym WhatsApp was ${row.incident_status} at ${row.created_at}. The connection is available again. This alert was queued during the outage. Open Developer Settings to review service health.`,
        row.id, "self_hosted");
      if (result === "skipped_disabled") continue;
      await supabaseJson(env, `/gateway_whatsapp_alerts?id=eq.${encodeURIComponent(row.id)}`, {
        method: "PATCH", headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "sent", sent_at: new Date().toISOString() }),
      });
    } catch { /* The saved delivery key makes a later retry safe. */ }
  }
}

const GATEWAY_LOW_DISK_WARNING_MB = 1024;

function dailyGatewayDiskAlertId(date = new Date()) {
  const day = date.toISOString().slice(0, 10).replaceAll("-", "");
  return `f17e5519-7e36-4ad3-a229-${day}0000`;
}

async function deliverGatewayHealthEmailAlert(env, incidentId, recipients, subject, text) {
  for (const recipientEmail of [...new Set(recipients.map(normalizeEmail).filter(Boolean))]) {
    await supabaseJson(env, "/gateway_health_alert_deliveries?on_conflict=incident_id,recipient_email", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify({ incident_id: incidentId, recipient_email: recipientEmail }),
    });
  }

  const appsScriptConfigured = Boolean((env.GYMOS_MAIL_SCRIPT_URL && env.GYMOS_MAIL_SECRET) ||
    (env.HEALTH_MAIL_SCRIPT_URL && env.HEALTH_MAIL_SECRET));
  const resendConfigured = Boolean(env.RESEND_API_KEY && env.OWNER_REPORT_FROM_EMAIL);
  if (!appsScriptConfigured && !resendConfigured) return { configured: false, sent: 0 };

  const pending = await supabaseJson(env,
    `/gateway_health_alert_deliveries?select=id,recipient_email,attempts&incident_id=eq.${encodeURIComponent(incidentId)}&status=neq.sent&attempts=lt.5&limit=10`);
  let sent = 0;
  for (const delivery of pending ?? []) {
    let delivered = false;
    let errorCode = null;
    try {
      let response;
      // Prefer the signed mailer during credential rotation; keep the legacy route as a
      // temporary fallback until the Apps Script project and Worker secrets are cut over.
      if (env.HEALTH_MAIL_SCRIPT_URL && env.HEALTH_MAIL_SECRET) {
        const url = new URL(env.HEALTH_MAIL_SCRIPT_URL);
        if (url.protocol !== "https:" || url.hostname !== "script.google.com" || !url.pathname.endsWith("/exec"))
          throw new Error("Invalid health mail endpoint");
        const payload = JSON.stringify({ time: Date.now(), id: delivery.id, to: delivery.recipient_email, subject, text });
        const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.HEALTH_MAIL_SECRET),
          { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const signature = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload))),
          byte => byte.toString(16).padStart(2, "0")).join("");
        response = await fetch(url.href, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ payload, signature }), signal: AbortSignal.timeout(15_000) });
        delivered = response.ok && (await safeJson(response))?.ok === true;
      } else if (env.GYMOS_MAIL_SCRIPT_URL && env.GYMOS_MAIL_SECRET) {
        const url = new URL(env.GYMOS_MAIL_SCRIPT_URL);
        if (url.protocol !== "https:" || url.hostname !== "script.google.com" || !url.pathname.endsWith("/exec"))
          throw new Error("Invalid GymOS mail endpoint");
        response = await fetch(url.href, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret: env.GYMOS_MAIL_SECRET, to: delivery.recipient_email,
            subject, text, key: `gateway-health-${delivery.id}` }), signal: AbortSignal.timeout(15_000) });
        delivered = response.ok && (await safeJson(response))?.ok === true;
      } else {
        response = await fetch("https://api.resend.com/emails", {
          method: "POST", headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json",
            "Idempotency-Key": `fitness-world-gateway-health-${delivery.id}` },
          body: JSON.stringify({ from: env.OWNER_REPORT_FROM_EMAIL, to: [delivery.recipient_email], subject, text }),
          signal: AbortSignal.timeout(15_000),
        });
        delivered = response.ok;
      }
      if (!delivered) errorCode = `EMAIL_HTTP_${response.status}`;
    } catch {
      errorCode = "EMAIL_UNAVAILABLE";
    }
    if (delivered) sent += 1;
    await supabaseJson(env, `/gateway_health_alert_deliveries?id=eq.${encodeURIComponent(delivery.id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: delivered ? "sent" : "failed", attempts: delivery.attempts + 1,
        last_error: errorCode, sent_at: delivered ? new Date().toISOString() : null }),
    });
  }
  return { configured: true, sent };
}

export async function monitorGatewayHealth(env) {
  const settings = await getSystemSettings(env);
  const gatewayUrl = resolveWaGatewayUrl(settings, env);
  let status = "unconfigured";
  let metrics = {};
  if (gatewayUrl && resolveWhatsappProvider(settings, env, true) === "self_hosted") {
    status = "unavailable";
    try {
      const gatewayToken = resolveWaGatewayToken(settings, env);
      const response = await fetch(`${gatewayUrl}/status`, {
        headers: gatewayToken ? { Authorization: `Bearer ${gatewayToken}` } : {},
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) {
        const payload = await safeJson(response);
        status = payload?.status === "connected" ? "connected" : "disconnected";
        const metric = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
        metrics = { p_uptime_seconds: metric(payload?.uptimeSeconds),
          p_memory_rss_mb: metric(payload?.memoryRssMb),
          p_disk_total_mb: metric(payload?.diskTotalMb), p_disk_free_mb: metric(payload?.diskFreeMb) };
      }
    } catch {
      // An unreachable app is different from a running app with a disconnected session.
    }
  }
  const state = await supabaseJson(env, "/rpc/record_gateway_health_check", {
    method: "POST", body: JSON.stringify({ p_status: status, ...metrics }),
  });
  try { await handleGatewayWhatsAppAlerts(env, settings, state, status); } catch { logWarn("gateway_whatsapp_alert_queue_failed", {}); }

  const diskFreeMb = metrics.p_disk_free_mb;
  let diskAlert = null;
  if (diskFreeMb !== null && diskFreeMb < GATEWAY_LOW_DISK_WARNING_MB) {
    const incidentId = dailyGatewayDiskAlertId();
    diskAlert = await deliverGatewayHealthEmailAlert(env, incidentId, [DEVELOPER_INCIDENT_EMAIL],
      "Fitness World VPS disk space is low",
      `The Fitness World gateway server reports ${diskFreeMb} MiB free, below the ${GATEWAY_LOW_DISK_WARNING_MB} MiB warning level. Check the Altare app data volume and remove only safe, expired files or increase available storage. WhatsApp session data is stored on that volume. The alert is deduplicated to one delivery per day.`);
  }
  if (!state?.active_incident_id) return { status, failureCount: state?.failure_count ?? 0, diskAlert };

  // Rebuild the outbox on every check. A crash between the incident and this insert is recoverable.
  let trainers = [];
  try { trainers = (await listAllTrainerAccounts(env)).filter(account => account.role === "trainer"); }
  catch { logWarn("gateway_trainer_recipients_unavailable", {}); }
  const recipients = [DEVELOPER_INCIDENT_EMAIL, ...trainers.map(account => account.email)];
  const alert = await deliverGatewayHealthEmailAlert(env, state.active_incident_id, recipients,
    "Fitness World service needs attention",
    `The gym server or WhatsApp connection is ${status === "unavailable" ? "unreachable" : "disconnected"}. Open Fitness World → Settings → WhatsApp to check its status and scan the QR code if needed. This is an automatic alert for the current incident.`);
  return { status, failureCount: state.failure_count, alertsSent: alert.sent, emailConfigured: alert.configured, diskAlert };
}

async function developerDiagnostics(env) {
  let supabase = "ok";
  let memberOwnershipReady = true;
  let orphanMembers = 0;
  let expiredActiveMembers = 0;
  let totalMembers = 0;
  let totalAttendance = 0;

  try {
    await keepSupabaseAlive(env);
    orphanMembers = await countRows(env, "members", [["owner_user_id", "is.null"]]);
    expiredActiveMembers = await countRows(env, "members", [
      ["status", "eq.Active"],
      ["membership_due", `lt.${isoDateInTimeZone()}`],
    ]);
    totalMembers = await countRows(env, "members", []);
    totalAttendance = await countRows(env, "attendance", []);
  } catch (error) {
    supabase = "error";
    memberOwnershipReady = false;
    logWarn("developer_diagnostics_partial_failure", { message: error instanceof Error ? error.message : "Unknown error" });
  }

  const settings = await getSystemSettings(env);
  const accounts = await listAllTrainerAccounts(env);
  const notificationSummary = getNotificationStatusSummary(settings, env);
  const waGatewayUrl = resolveWaGatewayUrl(settings, env);
  const configuredProvider = resolveWhatsappProvider(settings, env, true);
  let gatewayHealth = null;
  let gatewayAlertDeliveries = [];
  try {
    gatewayHealth = (await supabaseJson(env, "/gateway_health_state?select=status,checked_at,last_connected_at,failure_count,incident_started_at,active_incident_id,last_metrics_at,uptime_seconds,memory_rss_mb,disk_total_mb,disk_free_mb&id=eq.1&limit=1"))?.[0] ?? null;
    if (gatewayHealth?.active_incident_id) {
      gatewayAlertDeliveries = await supabaseJson(env,
        `/gateway_health_alert_deliveries?select=recipient_email,status,attempts,last_error,sent_at&incident_id=eq.${encodeURIComponent(gatewayHealth.active_incident_id)}&order=created_at.asc`);
    }
  } catch (error) {
    logWarn("gateway_health_diagnostics_unavailable", { message: error instanceof Error ? error.message : "Unknown error" });
  }

  return {
    api: "ok",
    supabase,
    smsConfigured: notificationSummary.smsConfigured && notificationSummary.smsEnabled,
    whatsAppConfigured: notificationSummary.whatsAppConfigured && notificationSummary.whatsappEnabled,
    gatewayHealth,
    gatewayAlertDeliveries,
    memberOwnershipReady,
    orphanMembers,
    expiredActiveMembers,
    totalMembers,
    totalAttendance,
    accounts: {
      total: accounts.length,
      developers: accounts.filter((account) => account.role === "developer").length,
      trainers: accounts.filter((account) => account.role === "trainer").length,
    },
    cron: {
      expiry: "00:00 IST daily",
      sms: "09:00 IST daily",
    },
    settings: {
      sms_enabled: settings.sms_enabled ?? "true",
      sms_provider: settings.sms_provider ?? "smsgate",
      smsgate_username: settings.smsgate_username ?? "",
      smsgate_device_id: settings.smsgate_device_id ?? "",
      whatsapp_enabled: settings.whatsapp_enabled ?? "true",
      whatsapp_provider: configuredProvider,
      whatsapp_gateway_url: waGatewayUrl,
      // Never return plaintext secrets over HTTP or echo Worker env secrets back into DB settings.
      whatsapp_gateway_token: "",
      developer_alert_whatsapp: settings.developer_alert_whatsapp ?? "",
      whatsapp_instance_id: settings.whatsapp_instance_id ?? (env.WHATSAPP_INSTANCE_ID ?? ""),
      whatsapp_token: "",
      fast2sms_api_key: "",
      db_keep_alive_enabled: settings.db_keep_alive_enabled ?? "false",
      sms_auto_reminder_paused: settings.sms_auto_reminder_paused ?? "false",
      whatsapp_auto_reminder_paused: settings.whatsapp_auto_reminder_paused ?? "false",
      twilio_account_sid: settings.twilio_account_sid ?? (env.TWILIO_ACCOUNT_SID ?? ""),
      twilio_auth_token: "",
      twilio_from_number: settings.twilio_from_number ?? (env.TWILIO_FROM_NUMBER ?? ""),
    },
    checkedAt: new Date().toISOString(),
  };
}

async function runDeveloperFix(env, body) {
  const action = requiredString(body.action, "fix action");
  if (action === "expire-members") {
    const changed = await runExpireStatus(env);
    return {
      message: "Expired member status check completed",
      changed,
    };
  }
  if (action === "send-sms-reminder") {
    const targetDate = isoDateInTimeZone(addDays(new Date(), 3));
    const sent = await runSmsReminder(env);
    return {
      message: "SMS reminder sweep completed",
      sent,
      targetDate,
    };
  }
  throw new ApiError(400, "UNKNOWN_FIX_ACTION", "Unknown developer fix action");
}

async function listTrainerAccounts(env, currentUser) {
  const accounts = await listAllTrainerAccounts(env);
  return accounts.map((account) => ({
    ...account,
    currentUser: account.id === currentUser.id,
  }));
}

async function listUnassignedMembers(env) {
  const params = new URLSearchParams({
    select: "id,reg_no,name,membership_start,membership_due,status",
    owner_user_id: "is.null",
    order: "reg_no.asc,id.asc",
  });
  const rows = await supabaseJsonAll(env, `/members?${params.toString()}`);
  return rows.map((row) => ({
    id: row.id,
    regNo: row.reg_no,
    name: row.name,
    membershipStart: row.membership_start,
    membershipDue: row.membership_due,
    status: row.status,
  }));
}

async function assignOrphanMember(env, memberId, targetUserId) {
  const accounts = await listAllTrainerAccounts(env);
  const target = accounts.find((account) => account.id === targetUserId);
  if (!target || target.role !== "trainer") {
    throw new ApiError(400, "INVALID_TRANSFER_TARGET", "Choose an existing trainer account to receive this member.");
  }
  const targetWorkspaceOwnerId = await resolveTrainerWorkspaceOwnerId(env, targetUserId);
  let result;
  try {
    result = await supabaseJson(env, "/rpc/assign_orphan_member_owner_atomic", {
      method: "POST",
      body: JSON.stringify({ p_member_id: memberId, p_target_user_id: targetWorkspaceOwnerId }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("ORPHAN_MEMBER_NOT_FOUND")) {
      throw new ApiError(409, "ORPHAN_MEMBER_ALREADY_ASSIGNED", "This member was already assigned. Refresh the ownership review and try again.");
    }
    throw error;
  }
  const assignment = {
    message: "Member ownership assigned successfully.",
    memberId: result?.memberId ?? memberId,
    regNo: result?.regNo ?? "",
    receipts: Number(result?.receipts ?? 0),
    renewals: Number(result?.renewals ?? 0),
  };
  logInfo("developer_orphan_member_assigned", {
    memberId: assignment.memberId,
    targetUserId,
    receipts: assignment.receipts,
    renewals: assignment.renewals,
  });
  return assignment;
}

async function listAllTrainerAccounts(env) {
  const payload = await supabaseAuthAdminJson(env, "/users?page=1&per_page=1000");
  const users = Array.isArray(payload?.users) ? payload.users : [];
  const allowed = allowedTrainerEmails(env);
  return users
    .filter((user) => {
      const role = explicitRoleFromUser(user);
      return role === "developer" || role === "trainer" || allowed.has(normalizeEmail(user.email));
    })
    .map(mapTrainerAccount)
    .sort((a, b) => a.email.localeCompare(b.email));
}

async function createTrainerAccount(env, body) {
  const input = validateAccountInput(body, { requirePassword: true });
  const accounts = await listAllTrainerAccounts(env);
  assertAccountCapacity(accounts, input.role);
  const reservationId = crypto.randomUUID();
  const knownRoleAccountIds = accounts.filter((account) => account.role === input.role).map((account) => account.id);
  try {
    await supabaseJson(env, "/rpc/reserve_trainer_account_slot", {
      method: "POST",
      body: JSON.stringify({
        p_role: input.role,
        p_known_account_ids: knownRoleAccountIds,
        p_reservation_id: reservationId,
      }),
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes("ACCOUNT_LIMIT_REACHED")) {
      throw new ApiError(409, "ACCOUNT_LIMIT_REACHED", `The gym has reached its ${input.role} account limit.`);
    }
    throw error;
  }

  try {
    const payload = await supabaseAuthAdminJson(env, "/users", {
      method: "POST",
      body: JSON.stringify({
        email: input.email,
        password: input.password,
        email_confirm: true,
        app_metadata: { role: input.role },
        user_metadata: { name: input.name },
      }),
    });
    await releaseTrainerAccountReservation(env, reservationId);
    return mapTrainerAccount(payload?.user ?? payload);
  } catch (error) {
    // A network/5xx failure may happen after Supabase Auth created the account.
    // Keep the slot leased in that ambiguous case instead of risking a 3rd owner.
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      await releaseTrainerAccountReservation(env, reservationId);
    }
    throw error;
  }
}

async function releaseTrainerAccountReservation(env, reservationId) {
  try {
    await supabaseJson(env, "/rpc/release_trainer_account_slot", {
      method: "POST",
      body: JSON.stringify({ p_reservation_id: reservationId }),
    });
  } catch {
    // The reservation has a short expiry lease; account creation still succeeds.
    logWarn("trainer_account_reservation_release_failed", {});
  }
}

async function updateTrainerAccount(env, accountId, body, currentUser) {
  const input = validateAccountInput(body, { requirePassword: false });
  const accounts = await listAllTrainerAccounts(env);
  const existing = accounts.find((account) => account.id === accountId);
  if (!existing) throw new ApiError(404, "ACCOUNT_NOT_FOUND", "Trainer account not found.");
  if (input.role !== existing.role) {
    throw new ApiError(409, "ACCOUNT_ROLE_IMMUTABLE", "Account roles are fixed after creation. Ask the developer to provision the correct role.");
  }
  assertAccountCapacity(accounts, input.role, accountId);
  const update = {
    app_metadata: { role: input.role },
    user_metadata: { name: input.name },
  };
  if (input.email) {
    update.email = input.email;
    update.email_confirm = true;
  }
  if (input.password) {
    update.password = input.password;
  }

  const payload = await supabaseAuthAdminJson(env, `/users/${encodeURIComponent(accountId)}`, {
    method: "PUT",
    body: JSON.stringify(update),
  });
  const account = mapTrainerAccount(payload?.user ?? payload);
  return {
    ...account,
    currentUser: account.id === currentUser.id,
  };
}

async function deleteTrainerAccount(env, accountId, currentUser) {
  if (accountId === currentUser.id) {
    throw new ApiError(400, "CANNOT_DELETE_SELF", "You cannot delete the account you are currently using");
  }
  try {
    const memberships = await listWorkspaceMemberships(env);
    if (memberships.some((membership) => membership.user_id === accountId) ||
        memberships.some((membership) => membership.workspace_owner_user_id === accountId)) {
      throw new ApiError(409, "ACCOUNT_IN_GYM_WORKSPACE", "Unlink or transfer the Fitness World workspace before deleting an owner account.");
    }
  } catch (error) {
    if (error instanceof ApiError && error.code === "ACCOUNT_IN_GYM_WORKSPACE") throw error;
    // Keep pre-migration developer account management available. Once the
    // migration is applied, the membership check prevents orphaning shared data.
  }
  const ownerFilterValue = `eq.${encodeURIComponent(accountId)}`;
  const [members, receipts, renewals] = await Promise.all([
    supabaseJson(env, `/members?select=id&owner_user_id=${ownerFilterValue}&limit=1`),
    supabaseJson(env, `/payment_receipts?select=id&owner_user_id=${ownerFilterValue}&limit=1`),
    supabaseJson(env, `/renewal_history?select=id&owner_user_id=${ownerFilterValue}&limit=1`),
  ]);
  if (members?.length || receipts?.length || renewals?.length) {
    throw new ApiError(409, "ACCOUNT_HAS_OWNED_DATA", "Transfer this trainer’s workspace to another account before deleting it.");
  }
  await supabaseAuthAdminJson(env, `/users/${encodeURIComponent(accountId)}`, {
    method: "DELETE",
  });
}

async function transferTrainerWorkspace(env, sourceUserId, targetUserId) {
  if (sourceUserId === targetUserId) {
    throw new ApiError(400, "INVALID_TRANSFER_TARGET", "Choose a different account to receive this workspace.");
  }
  const accounts = await listAllTrainerAccounts(env);
  const sourceExists = accounts.some((account) => account.id === sourceUserId);
  const targetExists = accounts.some((account) => account.id === targetUserId);
  if (!sourceExists || !targetExists) {
    throw new ApiError(404, "TRANSFER_ACCOUNT_NOT_FOUND", "Both trainer accounts must exist before transferring a workspace.");
  }
  const [sourceWorkspaceOwnerId, targetWorkspaceOwnerId] = await Promise.all([
    resolveTrainerWorkspaceOwnerId(env, sourceUserId),
    resolveTrainerWorkspaceOwnerId(env, targetUserId),
  ]);
  if (sourceWorkspaceOwnerId === targetWorkspaceOwnerId) {
    throw new ApiError(409, "WORKSPACE_ALREADY_SHARED", "These accounts already share one gym workspace. Use the workspace link action only to configure the two owners.");
  }
  const result = await supabaseJson(env, "/rpc/transfer_trainer_workspace_atomic", {
    method: "POST",
    body: JSON.stringify({ p_source_user_id: sourceUserId, p_target_user_id: targetUserId }),
  });
  return {
    message: "Workspace records transferred successfully.",
    members: Number(result?.members ?? 0),
    receipts: Number(result?.receipts ?? 0),
    renewals: Number(result?.renewals ?? 0),
    gymClosures: Number(result?.gymClosures ?? 0),
  };
}

function validateAccountInput(body, options) {
  const email = options.requirePassword ? requiredString(body.email, "email").toLowerCase() : optionalText(body.email)?.toLowerCase();
  const name = requiredString(body.name, "display name");
  const role = assertEnum(body.role, new Set(["developer", "trainer"]), "role");
  const password = typeof body.password === "string" && body.password.length > 0 ? body.password : undefined;

  if (email && !email.includes("@")) {
    throw new ApiError(400, "INVALID_EMAIL", "Account email is invalid");
  }
  if (options.requirePassword && (!password || password.length < 12)) {
    throw new ApiError(400, "WEAK_PASSWORD", "Password must be at least 12 characters");
  }
  if (!options.requirePassword && password && password.length < 12) {
    throw new ApiError(400, "WEAK_PASSWORD", "Password must be at least 12 characters");
  }

  return { email, name, role, password };
}

export function assertAccountCapacity(accounts, role, excludedAccountId) {
  const limit = ACCOUNT_ROLE_LIMITS.get(role);
  if (!limit) throw new ApiError(400, "INVALID_ACCOUNT_ROLE", "Account role must be developer or trainer.");
  const count = accounts.filter((account) => account.id !== excludedAccountId && account.role === role).length;
  if (count >= limit) {
    const label = role === "developer" ? "developer" : "owner";
    throw new ApiError(409, "ACCOUNT_LIMIT_REACHED", `Fitness World supports one developer account and three trainer accounts. The ${label} account limit has been reached.`);
  }
}

function mapTrainerAccount(user) {
  const metadata = user?.user_metadata ?? {};
  return {
    id: user?.id ?? "",
    email: user?.email ?? "",
    name: typeof metadata.name === "string" && metadata.name.trim() ? metadata.name.trim() : user?.email?.split("@")[0] ?? "Trainer",
    role: roleFromUser(user),
    createdAt: user?.created_at ?? new Date().toISOString(),
    confirmed: Boolean(user?.email_confirmed_at ?? user?.confirmed_at),
    currentUser: false,
  };
}

function allowedTrainerEmails(env) {
  const configured = String(env.TRAINER_EMAILS ?? "")
    .split(",")
    .map(normalizeEmail)
    .filter(Boolean);
  return new Set(configured);
}

function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

export async function applyRateLimit(request, env, scope, windowMs, maxRequests) {
  if (!env.RATE_LIMITER) {
    throw new ApiError(503, "RATE_LIMITER_UNAVAILABLE", "Request protection is temporarily unavailable. Try again shortly.");
  }

  const clientAddress = request.headers.get("cf-connecting-ip") ?? "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${scope}:${clientAddress}`));
  const objectName = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");

  try {
    const objectId = env.RATE_LIMITER.idFromName(objectName);
    const limiter = env.RATE_LIMITER.get(objectId);
    const response = await limiter.fetch("https://rate-limit.internal/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ windowMs, maxRequests }),
    });
    if (!response.ok) throw new Error("Rate-limit decision failed");
    const decision = await safeJson(response);
    if (typeof decision?.allowed !== "boolean") throw new Error("Rate-limit decision was invalid");
    if (!decision.allowed) {
      const retryAfter = Number.isInteger(decision.retryAfterSeconds) ? decision.retryAfterSeconds : 1;
      throw new ApiError(429, "RATE_LIMIT_EXCEEDED", "Too many requests. Try again after the cooldown.", retryAfter);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "RATE_LIMITER_UNAVAILABLE", "Request protection is temporarily unavailable. Try again shortly.");
  }
}

async function listMembers(env, user, params) {
  const restParams = new URLSearchParams({ select: "*", owner_user_id: ownerFilter(user) });
  const search = params.get("search")?.trim();
  const status = params.get("status");
  const goal = params.get("goal");
  const payment = params.get("payment");
  const openBalance = params.get("open_balance") === "true";
  const dueSoon = params.get("due_soon") === "true" || params.get("dueSoon") === "true";
  const sort = params.get("sort");
  const page = numberParam(params.get("page"));
  const limit = numberParam(params.get("limit"));

  if (search) {
    const clean = search.replace(/[(),]/g, " ").trim();
    restParams.set("or", `(name.ilike.*${clean}*,phone.ilike.*${clean}*,reg_no.ilike.*${clean}*)`);
  }
  if (status && status !== "All" && STATUS_VALUES.has(status)) restParams.set("status", `eq.${status}`);
  if (goal && goal !== "All Goals" && GOALS.has(goal)) restParams.set("goal", `eq.${goal}`);
  if (payment && payment !== "All Payments" && PAYMENT_STATUSES.has(payment)) restParams.set("payment_status", `eq.${payment}`);
  if (openBalance) restParams.set("balance_amount", "gt.0");
  if (dueSoon) {
    restParams.set("status", "eq.Active");
    restParams.set("membership_due", `gte.${isoDateInTimeZone()}`);
    restParams.append("membership_due", `lte.${isoDateInTimeZone(addDays(new Date(), 3))}`);
  }

  const ordering = sortOrder(sort);
  restParams.set("order", ordering.split(".")[0] === "id" ? ordering : `${ordering},id.asc`);
  const hasPagination = params.has("page") || params.has("limit");
  if (hasPagination && (!page || !limit || limit > 500)) {
    throw new ApiError(400, "INVALID_PAGINATION", "Page must be positive and limit must be between 1 and 500");
  }
  if (page && limit) {
    restParams.set("offset", String((page - 1) * limit));
    restParams.set("limit", String(limit));
    const rows = await supabaseJson(env, `/members?${restParams.toString()}`);
    return rows.map(mapMember);
  }

  const rows = await supabaseJsonAll(env, `/members?${restParams.toString()}`);
  return rows.map(mapMember);
}

async function getMember(env, user, memberId) {
  const rows = await supabaseJson(env, `/members?select=*&id=eq.${encodeURIComponent(memberId)}&owner_user_id=${ownerFilter(user)}&limit=1`);
  if (!rows[0]) {
    throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");
  }
  return mapMember(rows[0]);
}

async function createMember(env, user, input, signupId) {
  const [member] = await createMembers(env, user, [input], signupId);
  return member;
}

async function createMembers(env, user, inputs, signupId) {
  const normalizedInputs = inputs.map(normalizeMemberPayment);
  let rows;
  try {
    rows = await supabaseJson(env, "/rpc/create_members_idempotent", {
      method: "POST",
      body: JSON.stringify({
        p_owner_user_id: workspaceOwnerId(user),
        p_members: normalizedInputs.map((input) => ({
          ...memberInputToDb(input),
          initial_payment_method: input.initialPaymentMethod || "Cash",
          status: membershipStatusForDates(input.membershipDue, input.paymentStatus, undefined, input.membershipStart),
        })),
        p_paid_on: isoDateInTimeZone(),
        p_receipt_nos: normalizedInputs.map((input) => input.partialPaidAmount > 0 ? generateReceiptNo() : null),
        p_request_id: signupId,
      }),
    });
  } catch (error) {
    if (error instanceof Error && /MEMBER_SIGNUP_(REQUEST_REUSED|ALREADY_PROCESSED)/.test(error.message)) {
      throw new ApiError(409, "MEMBER_SIGNUP_ALREADY_PROCESSED", "This signup was already processed. Check the member list before submitting again.");
    }
    throw error;
  }
  if (!Array.isArray(rows) || rows.length !== inputs.length) {
    throw new ApiError(500, "MEMBERS_CREATE_FAILED", "The member signup could not be confirmed.");
  }
  return rows.map(mapMember);
}

async function updateMember(env, user, memberId, input) {
  const rows = await supabaseJson(env, `/members?id=eq.${encodeURIComponent(memberId)}&owner_user_id=${ownerFilter(user)}&status=neq.Deleted&select=*`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(memberProfileToDb(input)),
  });
  if (!rows[0]) {
    const current = await getMember(env, user, memberId);
    if (current.status === "Deleted") throw new ApiError(409, "MEMBER_DELETED", "Deleted members can’t be edited");
    throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");
  }
  return mapMember(rows[0]);
}

async function updatePayment(env, user, memberId, paymentStatus) {
  void env;
  void user;
  void memberId;
  void paymentStatus;
  throw new ApiError(409, "PAYMENT_STATUS_DERIVED", "Payment status follows recorded receipts. Record a receipt to update the balance.");
}

async function listAllPaymentReceipts(env, user) {
  const params = new URLSearchParams({
    select: "*",
    owner_user_id: ownerFilter(user),
    order: "paid_on.desc,created_at.desc,id.asc",
  });
  const rows = await supabaseJsonAll(env, `/payment_receipts?${params.toString()}`);
  return rows.map(mapPaymentReceipt);
}

async function listAllRenewalHistory(env, user) {
  const params = new URLSearchParams({
    select: "*",
    owner_user_id: ownerFilter(user),
    order: "renewed_on.desc,created_at.desc,id.asc",
  });
  const rows = await supabaseJsonAll(env, `/renewal_history?${params.toString()}`);
  return rows.map(mapRenewalHistory);
}

async function listAllAttendance(env, user) {
  const params = new URLSearchParams({
    select: "*,members!inner(owner_user_id)",
    "members.owner_user_id": ownerFilter(user),
    order: "visit_date.desc,id.asc",
  });
  const rows = await supabaseJsonAll(env, `/attendance?${params.toString()}`);
  return rows.map(mapAttendance);
}

async function listLatestAttendance(env, user) {
  const params = new URLSearchParams({
    select: "id,member_id,visit_date,weight_kg,created_at,owner_user_id",
    owner_user_id: ownerFilter(user),
    order: "member_id.asc",
  });
  const rows = await supabaseJsonAll(env, `/member_latest_attendance?${params.toString()}`);
  return rows.map(mapAttendance);
}

async function listGymClosures(env, user) {
  const params = new URLSearchParams({
    select: "id,closure_date,name,created_at",
    owner_user_id: ownerFilter(user),
    order: "closure_date.asc,id.asc",
  });
  const rows = await supabaseJsonAll(env, `/gym_closures?${params.toString()}`);
  return rows.map((row) => ({ id: row.id, closureDate: row.closure_date, name: row.name, createdAt: row.created_at }));
}

async function createGymClosure(env, user, input) {
  try {
    const rows = await supabaseJson(env, "/gym_closures", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ owner_user_id: workspaceOwnerId(user), closure_date: input.closureDate, name: input.name }),
    });
    if (!rows?.[0]) throw new ApiError(500, "GYM_CLOSURE_CREATE_FAILED", "Unable to save this gym closure");
    const row = rows[0];
    return { id: row.id, closureDate: row.closure_date, name: row.name, createdAt: row.created_at };
  } catch (error) {
    if (error instanceof ApiError && error.code === "23505") {
      throw new ApiError(409, "GYM_CLOSURE_EXISTS", "A closure is already set for this date.");
    }
    throw error;
  }
}

async function deleteGymClosure(env, user, closureId) {
  const params = new URLSearchParams({
    id: `eq.${closureId}`,
    owner_user_id: ownerFilter(user),
    select: "id",
  });
  const rows = await supabaseJson(env, `/gym_closures?${params.toString()}`, {
    method: "DELETE",
    headers: { Prefer: "return=representation" },
  });
  if (!rows?.[0]) throw new ApiError(404, "GYM_CLOSURE_NOT_FOUND", "Gym closure not found.");
}

async function listPaymentReceipts(env, user, memberId) {
  await getMember(env, user, memberId);
  const params = new URLSearchParams({
    select: "*,payment_receipt_deliveries(status,last_error_code),payment_receipt_channel_deliveries(channel,status,last_error_code)",
    member_id: `eq.${memberId}`,
    owner_user_id: ownerFilter(user),
    order: "paid_on.desc,created_at.desc,id.asc",
  });
  const rows = await supabaseJsonAll(env, `/payment_receipts?${params.toString()}`);
  return rows.map(mapPaymentReceipt);
}

async function listRenewalHistory(env, user, memberId) {
  await getMember(env, user, memberId);
  const params = new URLSearchParams({
    select: "*",
    member_id: `eq.${memberId}`,
    owner_user_id: ownerFilter(user),
    order: "renewed_on.desc,created_at.desc,id.asc",
  });
  const rows = await supabaseJsonAll(env, `/renewal_history?${params.toString()}`);
  return rows.map(mapRenewalHistory);
}

async function getMemberNotificationHistory(env, user, memberId) {
  await getMember(env, user, memberId);
  const rows = await supabaseJson(env, "/rpc/member_notification_history", {
    method: "POST",
    body: JSON.stringify({
      p_workspace_owner_user_id: workspaceOwnerId(user),
      p_member_id: memberId,
    }),
  });
  return Array.isArray(rows) ? rows : [];
}

async function receiveIncomingPaymentClaim(env, body, ctx) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "INVALID_INCOMING_PAYMENT_CLAIM", "The WhatsApp message could not be read safely.");
  }
  const ownerUserId = typeof env.GYM_WORKSPACE_OWNER_USER_ID === "string" ? env.GYM_WORKSPACE_OWNER_USER_ID : "";
  if (!UUID_RE.test(ownerUserId)) {
    throw new ApiError(503, "PAYMENT_CLAIM_OWNER_NOT_CONFIGURED", "The gym owner workspace is not configured for incoming WhatsApp claims.");
  }
  const providerMessageId = typeof body.providerMessageId === "string" ? body.providerMessageId.trim() : "";
  const senderPhone = typeof body.senderPhone === "string" ? body.senderPhone.replace(/\D/g, "") : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const receivedAt = typeof body.receivedAt === "string" ? new Date(body.receivedAt) : new Date();
  if (!providerMessageId || providerMessageId.length > 200 || !/^\d{10,15}$/.test(senderPhone) ||
      !message || message.length > 800 || !Number.isFinite(receivedAt.getTime())) {
    throw new ApiError(400, "INVALID_INCOMING_PAYMENT_CLAIM", "The WhatsApp message could not be read safely.");
  }
  // Only the trainer link handshake is handled from chat. Payment remains a
  // manual GymOS action, so a trainer message cannot create a receipt.
  if (/^FW\s+LINK\b/i.test(message)) {
    return receiveTrainerWhatsAppReply(env, { senderPhone, message, receivedAt: receivedAt.toISOString() }, ctx);
  }
  if (/^FW\s+(?:PAID|DUE)\b/i.test(message)) {
    return { accepted: false, reason: "trainer_payment_commands_disabled" };
  }
  if (!isPaymentClaimMessage(message)) return { accepted: false, reason: "not_a_payment_claim" };

  const result = await supabaseJson(env, "/rpc/receive_whatsapp_payment_claim", {
    method: "POST",
    body: JSON.stringify({
      p_workspace_owner_user_id: ownerUserId,
      p_provider_message_id: providerMessageId,
      p_sender_phone: senderPhone,
      p_message_excerpt: message,
      p_received_at: receivedAt.toISOString(),
    }),
  });
  return { accepted: true, duplicate: result?.duplicate === true };
}

export function isPaymentClaimMessage(message) {
  const normalized = String(message ?? "").toLocaleLowerCase("ta-IN");
  return /\b(paid|payment\s+(?:done|sent|complete|completed)|i\s+(?:have\s+)?paid|amount\s+sent|upi\s+sent)\b/.test(normalized) ||
    /(பணம்\s*(?:கட்டினேன்|செலுத்தினேன்|அனுப்பிட்டேன்|அனுப்பினேன்)|பே\s*பண்ணிட்டேன்)/.test(normalized);
}

function constantTimeSecretMatches(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length < 32 || provided.length > 512) return false;
  const maxLength = Math.max(provided.length, expected.length);
  let difference = provided.length ^ expected.length;
  for (let index = 0; index < maxLength; index += 1) {
    difference |= (provided.charCodeAt(index) || 0) ^ (expected.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function parseClaimAmount(value) {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 1 || amount > 1_000_000 || Math.round(amount * 100) !== amount * 100) {
    throw new ApiError(400, "INVALID_PAYMENT_AMOUNT", "Enter a verified payment amount up to ₹10,00,000 with at most two decimal places.");
  }
  return amount;
}

function parseClaimDate(value) {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) throw new ApiError(400, "INVALID_PAYMENT_DATE", "Choose the date you verified the payment.");
  const date = new Date(`${value}T12:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || value > isoDateInTimeZone()) {
    throw new ApiError(400, "INVALID_PAYMENT_DATE", "Payment date must be a real date that is not in the future.");
  }
  return value;
}

function parseClaimNote(value) {
  if (typeof value !== "string" || value.length > 180) throw new ApiError(400, "INVALID_PAYMENT_NOTE", "Payment note must be 180 characters or fewer.");
  return value.trim() || null;
}

function mapPaymentClaim(row) {
  return {
    id: row.id,
    providerMessageId: row.provider_message_id,
    senderPhone: row.sender_phone,
    memberId: row.member_id ?? null,
    matchStatus: row.match_status,
    message: row.message_excerpt,
    receivedAt: row.received_at,
    status: row.status,
    memberName: row.member_name ?? null,
    memberRegNo: row.member_reg_no ?? null,
    memberBalance: Number(row.member_balance ?? 0),
  };
}

function validateOwnerReportSettings(body) {
  const monthlyReportEnabled = optionalBoolean(body.monthlyReportEnabled, "monthlyReportEnabled");
  return { monthlyReportEnabled };
}

async function getOwnerReportSettings(env, user) {
  const ownerUserId = workspaceOwnerId(user);
  const rows = await supabaseJson(env, `/gym_owner_report_settings?select=monthly_report_enabled,email_enabled,whatsapp_enabled,whatsapp_recipient,updated_at&workspace_owner_user_id=eq.${encodeURIComponent(ownerUserId)}&limit=1`);
  const row = rows?.[0] ?? {};
  const ownerEmails = await listOwnerEmailsForWorkspace(env, ownerUserId);
  const reports = await supabaseJson(env, `/gym_owner_monthly_reports?select=id,period_start,created_at&workspace_owner_user_id=eq.${encodeURIComponent(ownerUserId)}&order=period_start.desc&limit=1`);
  let lastReport = null;
  if (reports?.[0]) {
    const report = reports[0];
    const deliveries = await supabaseJson(env, `/gym_owner_report_deliveries?select=status&report_id=eq.${encodeURIComponent(report.id)}`);
    const statuses = Array.isArray(deliveries) ? deliveries.map((delivery) => delivery.status) : [];
    lastReport = {
      periodStart: report.period_start,
      createdAt: report.created_at,
      sent: statuses.filter((status) => status === "sent").length,
      pending: statuses.filter((status) => status === "pending" || status === "sending").length,
      failed: statuses.filter((status) => status === "failed").length,
      unknown: statuses.filter((status) => status === "unknown").length,
    };
  }
  return {
    monthlyReportEnabled: row.monthly_report_enabled ?? false,
    emailEnabled: false,
    whatsappEnabled: true,
    whatsappRecipient: "",
    ownerEmails,
    emailConfigured: false,
    schedule: "Last day of each month at 9:00 AM India time",
    lastReport,
  };
}

async function listOwnerEmailsForWorkspace(env, workspaceOwnerUserId) {
  const accounts = (await listAllTrainerAccounts(env)).filter((account) => account.role === "trainer");
  let memberships = [];
  try {
    memberships = await listWorkspaceMemberships(env);
  } catch {
    // Before the workspace migration, the signed-in owner is still the only recipient.
  }
  const ownerByUserId = new Map(memberships.map((membership) => [membership.user_id, membership.workspace_owner_user_id]));
  return [...new Set(accounts
    .filter((account) => account.id === workspaceOwnerUserId || ownerByUserId.get(account.id) === workspaceOwnerUserId)
    .map((account) => normalizeEmail(account.email))
    .filter(Boolean))].sort();
}

async function listVerifiedTrainerWhatsAppPhones(env, workspaceOwnerUserId) {
  const memberships = await listWorkspaceMemberships(env);
  const trainerIds = memberships
    .filter((membership) => membership.workspace_owner_user_id === workspaceOwnerUserId)
    .map((membership) => membership.user_id);
  if (!trainerIds.includes(workspaceOwnerUserId)) trainerIds.push(workspaceOwnerUserId);
  const ids = trainerIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return [];
  const rows = await supabaseJsonAll(env,
    `/trainer_whatsapp_followup_settings?select=trainer_id,phone&verified_at=not.is.null&trainer_id=in.(${ids.join(",")})`);
  return [...new Set(rows
    .filter((row) => ids.includes(row.trainer_id) && /^91[6-9]\d{9}$/.test(row.phone))
    .map((row) => `+${row.phone}`))].sort();
}

async function createPaymentReceipt(env, user, memberId, input) {
  await getMember(env, user, memberId);
  const receiptNo = input.receiptNo || generateReceiptNo();
  let rpcResult;
  try {
    rpcResult = await supabaseJson(env, "/rpc/collect_member_payment_atomic", {
    method: "POST",
    body: JSON.stringify({
      p_member_id: memberId,
      p_owner_user_id: workspaceOwnerId(user),
      p_paid_on: input.paidOn,
      p_amount: input.amount,
      p_method: input.method,
      p_note: input.note ?? "",
      p_receipt_no: receiptNo,
      p_today: isoDateInTimeZone(),
      p_idempotency_key: input.idempotencyKey,
    }),
  });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "Unable to record payment";
    if (message.includes("MEMBER_NOT_FOUND")) throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");
    if (message.includes("MEMBER_DELETED")) throw new ApiError(409, "MEMBER_DELETED", "Deleted members cannot receive payments");
    if (message.includes("PAYMENT_REQUEST_KEY_REUSED")) throw new ApiError(409, "PAYMENT_REQUEST_KEY_REUSED", "This request key was already used for a different payment. Start a new payment attempt.");
    if (message.includes("PAYMENT_DATE_IN_FUTURE")) throw new ApiError(400, "PAYMENT_DATE_IN_FUTURE", "Payment date can’t be in the future");
    if (message.includes("PAYMENT_NOT_REQUIRED")) throw new ApiError(400, "PAYMENT_NOT_REQUIRED", "This member has no fees to collect");
    if (message.includes("PAYMENT_ALREADY_SETTLED")) throw new ApiError(409, "PAYMENT_ALREADY_SETTLED", "This member has no pending balance");
    if (message.includes("PAYMENT_EXCEEDS_BALANCE")) {
      const balance = message.match(/₹([\d.]+)/)?.[1];
      throw new ApiError(400, "PAYMENT_EXCEEDS_BALANCE", balance ? `Payment cannot exceed the pending balance of ₹${balance}` : "Payment exceeds the pending balance");
    }
    throw caught;
  }

  if (!rpcResult?.receipt || !rpcResult?.member) throw new ApiError(500, "PAYMENT_RECEIPT_CREATE_FAILED", "Unable to create payment receipt");

  return {
    receipt: mapPaymentReceipt(rpcResult.receipt),
    member: mapMember(rpcResult.member),
  };
}

async function renewMember(env, user, memberId, membershipStart, membershipDue, feesAmount, planType, paymentStatus = "Pending", partialPaidAmount = 0, paymentMethod = "Cash", idempotencyKey = crypto.randomUUID()) {
  const member = await getMember(env, user, memberId);
  const newPlan = planType ?? member.planType;
  if (member.status === "Deleted") throw new ApiError(409, "MEMBER_DELETED", "Deleted members cannot be renewed");
  if (newPlan !== "Custom") membershipDue = calculatePlanDueDate(membershipStart, newPlan);
  assertDueDateOrder(membershipStart, membershipDue);
  const normalizedPayment = normalizeMemberPayment({
    ...member,
    feesAmount,
    paymentStatus,
    partialPaidAmount,
  });
  
  const receiptNo = normalizedPayment.partialPaidAmount > 0 ? generateReceiptNo() : null;
  const renewedOn = isoDateInTimeZone();
  let renewalResult;
  try {
    renewalResult = await supabaseJson(env, "/rpc/renew_member_atomic_idempotent", {
      method: "POST",
      body: JSON.stringify({
        p_member_id: memberId,
        p_owner_user_id: workspaceOwnerId(user),
        p_membership_start: membershipStart,
        p_membership_due: membershipDue,
        p_fees_amount: feesAmount,
        p_plan_type: newPlan,
        p_payment_status: normalizedPayment.paymentStatus,
        p_partial_paid_amount: normalizedPayment.partialPaidAmount,
        p_balance_amount: normalizedPayment.balanceAmount,
        p_status: membershipStatusForDates(membershipDue, normalizedPayment.paymentStatus, undefined, membershipStart),
        p_receipt_no: receiptNo,
        p_payment_method: paymentMethod,
        p_renewed_on: renewedOn,
        p_idempotency_key: idempotencyKey,
      }),
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "Unable to renew member";
    if (message.includes("MEMBER_NOT_FOUND")) throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");
    if (message.includes("MEMBER_DELETED")) throw new ApiError(409, "MEMBER_DELETED", "Deleted members cannot be renewed");
    if (message.includes("RENEWAL_ALREADY_SCHEDULED")) throw new ApiError(409, "RENEWAL_ALREADY_SCHEDULED", "A next plan is already scheduled for this member");
    if (message.includes("RENEWAL_ALREADY_RECORDED")) throw new ApiError(409, "RENEWAL_ALREADY_RECORDED", "A renewal already exists for this start date");
    if (message.includes("RENEWAL_REQUEST_KEY_REUSED")) throw new ApiError(409, "RENEWAL_REQUEST_KEY_REUSED", "This renewal request key was already used for different details");
    throw caught;
  }
  if (!renewalResult?.member) throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");

  return mapMember(renewalResult.member);
}

async function suspendMember(env, user, memberId) {
  const member = await getMember(env, user, memberId);
  if (member.status === "Deleted") throw new ApiError(409, "MEMBER_DELETED", "Deleted members cannot be suspended or reactivated");
  const nextStatus = member.status === "Suspended"
    ? membershipStatusForDates(member.membershipDue, member.paymentStatus, undefined, member.membershipStart)
    : "Suspended";
  const rows = await supabaseJson(env, `/members?id=eq.${encodeURIComponent(memberId)}&owner_user_id=${ownerFilter(user)}&select=*`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: nextStatus }),
  });
  if (!rows[0]) throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");
  return mapMember(rows[0]);
}

async function deleteMember(env, user, memberId) {
  const rows = await supabaseJson(env, `/members?id=eq.${encodeURIComponent(memberId)}&owner_user_id=${ownerFilter(user)}&select=*`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "Deleted" }),
  });
  if (!rows[0]) throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");
  return mapMember(rows[0]);
}

async function listAttendance(env, user, memberId, month) {
  await getMember(env, user, memberId);
  const params = new URLSearchParams({
    select: "*",
    member_id: `eq.${memberId}`,
    order: "visit_date.desc,id.asc",
  });
  if (month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new ApiError(400, "INVALID_ATTENDANCE_MONTH", "Month must use YYYY-MM format");
    }
    const [year, monthNumber] = month.split("-").map(Number);
    const nextMonthStart = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
    params.set("visit_date", `gte.${month}-01`);
    params.append("visit_date", `lt.${nextMonthStart}`);
  }
  const rows = await supabaseJsonAll(env, `/attendance?${params.toString()}`);
  return rows.map(mapAttendance);
}

async function createAttendance(env, user, memberId, visitDate, weightKg) {
  try {
    const rows = await supabaseJson(env, "/rpc/create_attendance_atomic", {
      method: "POST",
      body: JSON.stringify({
        p_member_id: memberId,
        p_owner_user_id: workspaceOwnerId(user),
        p_visit_date: visitDate,
        p_weight_kg: weightKg ?? null,
        p_today: isoDateInTimeZone(),
      }),
    });
    return mapAttendance(rows[0]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("MEMBER_NOT_FOUND")) throw new ApiError(404, "MEMBER_NOT_FOUND", "Member not found");
    if (message.includes("MEMBER_DELETED")) throw new ApiError(409, "MEMBER_DELETED", "Deleted members can’t check in");
    if (message.includes("VISIT_DATE_IN_FUTURE")) throw new ApiError(400, "VISIT_DATE_IN_FUTURE", "A visit can’t be recorded for a future date");
    if (message.includes("VISIT_OUTSIDE_MEMBERSHIP")) throw new ApiError(400, "VISIT_OUTSIDE_MEMBERSHIP", "Choose a date within the member’s membership period");
    if (message.includes("GYM_CLOSED")) throw new ApiError(409, "GYM_CLOSED", message.includes("Sundays") ? "The gym is closed on Sundays. Membership dates still follow the calendar." : "The gym is closed on this date. Membership dates still follow the calendar.");
    if (message.includes("MEMBERSHIP_INACTIVE")) throw new ApiError(409, "MEMBERSHIP_INACTIVE", "This member can’t check in today while their membership is inactive");
    if (message.includes("VISIT_ALREADY_LOGGED")) throw new ApiError(409, "VISIT_ALREADY_LOGGED", "A visit is already logged for this member on that date");
    throw error;
  }
}

async function deleteAttendance(env, user, attendanceId) {
  const rows = await supabaseJson(env, `/attendance?select=id,member_id&id=eq.${encodeURIComponent(attendanceId)}&limit=1`);
  if (!rows[0]) throw new ApiError(404, "ATTENDANCE_NOT_FOUND", "Attendance entry not found");
  await getMember(env, user, rows[0].member_id);
  await supabaseJson(env, `/attendance?id=eq.${encodeURIComponent(attendanceId)}`, {
    method: "DELETE",
  });
}

async function getDashboardStats(env, user) {
  const today = isoDateInTimeZone();
  const weekEnd = isoDateInTimeZone(addDays(new Date(), 7));
  const monthStart = `${today.slice(0, 8)}01`;

  const [total, active, expired, pending, partiallyPaid, due, newThisMonth] = await Promise.all([
    countRows(env, "members", [["owner_user_id", ownerFilter(user)], ["status", "neq.Deleted"]]),
    countRows(env, "members", [["owner_user_id", ownerFilter(user)], ["status", "eq.Active"]]),
    countRows(env, "members", [["owner_user_id", ownerFilter(user)], ["status", "eq.Expired"]]),
    countRows(env, "members", [["owner_user_id", ownerFilter(user)], ["status", "neq.Deleted"], ["payment_status", "eq.Pending"]]),
    countRows(env, "members", [["owner_user_id", ownerFilter(user)], ["status", "neq.Deleted"], ["payment_status", "eq.Partially Paid"]]),
    countRows(env, "members", [
      ["owner_user_id", ownerFilter(user)],
      ["status", "eq.Active"],
      ["membership_due", `gte.${today}`],
      ["membership_due", `lte.${weekEnd}`],
    ]),
    countRows(env, "members", [["owner_user_id", ownerFilter(user)], ["status", "neq.Deleted"], ["created_at", `gte.${monthStart}`]]),
  ]);

  return {
    total_members: total,
    active,
    expired,
    due_this_week: due,
    pending_payments: pending + partiallyPaid,
    new_this_month: newThisMonth,
  };
}

async function getPaymentReceiptSummary(env, user, windows) {
  const summary = await supabaseJson(env, "/rpc/payment_receipt_summary_for_trainer", {
    method: "POST",
    body: JSON.stringify({
      p_owner_user_id: workspaceOwnerId(user),
      p_range_start: windows.rangeStart,
      p_range_end: windows.rangeEnd,
      p_current_month_start: windows.currentMonthStart,
      p_current_month_end: windows.currentMonthEnd,
      p_selected_month_start: windows.selectedMonthStart,
      p_selected_month_end: windows.selectedMonthEnd,
    }),
  });
  if (!summary || typeof summary !== "object") {
    throw new ApiError(502, "PAYMENT_SUMMARY_FAILED", "Database returned an invalid payment summary");
  }
  return {
    allTimeCollectedAmount: Number(summary.allTimeCollectedAmount ?? 0),
    thisMonthCollectedAmount: Number(summary.thisMonthCollectedAmount ?? 0),
    rangeCollectedAmount: Number(summary.rangeCollectedAmount ?? 0),
    rangeMemberIds: Array.isArray(summary.rangeMemberIds) ? summary.rangeMemberIds.map(String) : [],
    activityMemberCount: Number(summary.activityMemberCount ?? 0),
    activityMemberIds: Array.isArray(summary.activityMemberIds) ? summary.activityMemberIds.map(String) : [],
    rangeNewMemberCount: Number(summary.rangeNewMemberCount ?? 0),
    rangeRenewalCount: Number(summary.rangeRenewalCount ?? 0),
    currentMonthActivityMemberCount: Number(summary.currentMonthActivityMemberCount ?? 0),
    currentMonthNewMemberCount: Number(summary.currentMonthNewMemberCount ?? 0),
    currentMonthRenewalCount: Number(summary.currentMonthRenewalCount ?? 0),
    monthCollectedAmount: Number(summary.monthCollectedAmount ?? 0),
    monthReceiptCount: Number(summary.monthReceiptCount ?? 0),
    monthMemberCount: Number(summary.monthMemberCount ?? 0),
  };
}

async function runExpireStatus(env) {
  const today = isoDateInTimeZone();
  
  // 1. Expire plans that ended before today.
  const rows1 = await supabaseJson(env, `/members?status=eq.Active&membership_due=lt.${today}&select=id`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "Expired" }),
  });

  const scheduledExpired = await supabaseJson(env, `/members?status=eq.Scheduled&membership_due=lt.${today}&select=id`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "Expired" }),
  });
  
  // 2. Expire plans ending today with an unpaid current plan.
  const rows2 = await supabaseJson(env, `/members?status=in.(Active,Scheduled)&membership_due=eq.${today}&payment_status=in.(Pending,Partially%20Paid)&select=id`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "Expired" }),
  });

  // 3. Activate plans whose start date has arrived.
  const started = await supabaseJson(env, `/members?status=eq.Scheduled&membership_start=lte.${today}&membership_due=gte.${today}&select=id`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ status: "Active" }),
  });

  return rows1.length + scheduledExpired.length + rows2.length + started.length;
}

function isMemberPlanLessThanOneMonth(member) {
  if (member.planType !== "Custom") return false;
  if (!member.membershipStart || !member.membershipDue) return false;
  const start = new Date(member.membershipStart);
  const due = new Date(member.membershipDue);
  const diffTime = due.getTime() - start.getTime();
  const diffDays = Math.round(diffTime / ONE_DAY_MS);
  return diffDays < 30;
}

async function runSmsReminder(env) {
  await supabaseJson(env, "/rpc/expire_stale_notification_deliveries", {
    method: "POST",
    body: JSON.stringify({ p_today: isoDateInTimeZone() }),
  });
  const settings = await getSystemSettings(env);
  const notificationSummary = getNotificationStatusSummary(settings, env);
  const hasSms = notificationSummary.smsConfigured && notificationSummary.smsEnabled && !notificationSummary.smsAutoPaused;
  const hasWhatsApp = notificationSummary.whatsAppConfigured && notificationSummary.whatsappEnabled && !notificationSummary.whatsappAutoPaused;



  let sent = 0;
  const today = isoDateInTimeZone();
  const scopedSmsOwners = new Set((await supabaseJsonAll(env, "/gym_smsgate_settings?select=workspace_owner_user_id")).map(row => row.workspace_owner_user_id));
  const preferences = new Map((await supabaseJsonAll(env, "/gym_reminder_preferences?select=workspace_owner_user_id,sms_paused,whatsapp_paused"))
    .map(row => [row.workspace_owner_user_id, row]));
  const canSend = (owner, channel) => channel === "sms"
    ? (hasSms || (notificationSummary.smsEnabled && !notificationSummary.smsAutoPaused && scopedSmsOwners.has(owner))) && !preferences.get(owner)?.sms_paused
    : hasWhatsApp && !preferences.get(owner)?.whatsapp_paused;
  const threeDayMembers = await membersDueInThreeDays(env, today);
  for (const member of threeDayMembers) {
    if (isMemberPlanLessThanOneMonth(member)) continue;
    const scheduledFor = isoDateInTimeZone(addDays(new Date(`${member.membershipDue}T12:00:00+05:30`), -3));
    if (scheduledFor > today) continue;
    const message = createReminderText(member, today);
    if (canSend(member.ownerUserId, "sms") && member.smsReminderOptIn) {
      if (await deliverReminderChannel(env, member, "renewal_3day", "sms", scheduledFor, message)) sent += 1;
    }
    if (canSend(member.ownerUserId, "whatsapp") && member.whatsappReminderOptIn) {
      if (await deliverReminderChannel(env, member, "renewal_3day", "whatsapp", scheduledFor, message)) sent += 1;
    }
  }

  const dueTodayMembers = await membersDueToday(env, today);
  for (const member of dueTodayMembers) {
    if (isMemberPlanLessThanOneMonth(member)) continue;
    const scheduledFor = member.membershipDue;
    const message = createDueDayReminderText(member, today);
    if (canSend(member.ownerUserId, "sms") && member.smsReminderOptIn) {
      if (await deliverReminderChannel(env, member, "renewal_due", "sms", scheduledFor, message)) sent += 1;
    }
    if (canSend(member.ownerUserId, "whatsapp") && member.whatsappReminderOptIn) {
      if (await deliverReminderChannel(env, member, "renewal_due", "whatsapp", scheduledFor, message)) sent += 1;
    }
  }

  const balanceDueMembers = await supabaseJsonAll(env, `/rpc/list_overdue_balance_reminder_members?p_today=${today}`);
  for (const row of balanceDueMembers) {
    const member = { id: row.id, ownerUserId: row.owner_user_id, phone: row.phone };
    const message = "Hi, your Fitness World membership has an overdue balance. If you have already paid, please share the payment details so your trainer can verify it. - Fitness World";
    if (canSend(member.ownerUserId, "sms") && row.sms_reminder_opt_in) {
      if (await deliverReminderChannel(env, member, "balance_overdue", "sms", row.scheduled_for, message)) sent += 1;
    }
    if (canSend(member.ownerUserId, "whatsapp") && row.whatsapp_reminder_opt_in) {
      if (await deliverReminderChannel(env, member, "balance_overdue", "whatsapp", row.scheduled_for, message)) sent += 1;
    }
  }

  return sent;
}

async function membersDueInThreeDays(env, today = isoDateInTimeZone()) {
  const oldestDueDate = isoDateInTimeZone(addDays(new Date(`${today}T12:00:00+05:30`), -(REMINDER_CATCHUP_DAYS - 3)));
  const latestDueDate = isoDateInTimeZone(addDays(new Date(`${today}T12:00:00+05:30`), 3));
  const params = new URLSearchParams({
    select: "*",
    status: "in.(Active,Expired)",
    and: `(membership_due.gte.${oldestDueDate},membership_due.lte.${latestDueDate})`,
    or: "(sms_reminder_opt_in.eq.true,whatsapp_reminder_opt_in.eq.true)",
  });
  const rows = await supabaseJsonAll(env, `/members?${params.toString()}`);
  return rows.map(mapMember);
}

async function membersDueToday(env, today = isoDateInTimeZone()) {
  const oldestDueDate = isoDateInTimeZone(addDays(new Date(`${today}T12:00:00+05:30`), -REMINDER_CATCHUP_DAYS));
  const params = new URLSearchParams({
    select: "*",
    status: "in.(Active,Expired)",
    and: `(membership_due.gte.${oldestDueDate},membership_due.lte.${today})`,
    or: "(sms_reminder_opt_in.eq.true,whatsapp_reminder_opt_in.eq.true)",
  });
  const rows = await supabaseJsonAll(env, `/members?${params.toString()}`);
  return rows.map(mapMember);
}

async function deliverReminderChannel(env, member, reminderType, channel, scheduledFor, message) {
  if (!member.ownerUserId) {
    logWarn("reminder_delivery_missing_owner", { memberId: member.id, reminderType, channel });
    return false;
  }

  const claims = await supabaseJson(env, "/rpc/claim_notification_delivery", {
    method: "POST",
    body: JSON.stringify({
      p_owner_user_id: member.ownerUserId,
      p_member_id: member.id,
      p_reminder_type: reminderType,
      p_channel: channel,
      p_scheduled_for: scheduledFor,
    }),
  });
  const claim = Array.isArray(claims) ? claims[0] : null;
  if (!claim?.delivery_id || !claim.lease_token) return false;

  let providerRequestId = null;
  let sendError = null;
  try {
    providerRequestId = channel === "sms"
      ? await sendSms(env, member.phone, message, null, member.ownerUserId)
      : await sendWhatsApp(env, member.phone, message, claim.delivery_id);
    if (providerRequestId === "skipped_disabled") {
      throw new ApiError(503, "NOTIFICATION_CHANNEL_DISABLED", "The notification channel is disabled");
    }
  } catch (error) {
    sendError = error;
  }

  const finished = await supabaseJson(env, "/rpc/finish_notification_delivery", {
    method: "POST",
    body: JSON.stringify({
      p_delivery_id: claim.delivery_id,
      p_lease_token: claim.lease_token,
      p_succeeded: sendError === null,
      p_ambiguous: Boolean(sendError?.deliveryUnknown),
      p_retryable: Boolean(sendError?.deliveryRetryable),
      p_provider_request_id: providerRequestId,
      p_error_code: sendError?.code ?? (sendError ? "PROVIDER_SEND_FAILED" : null),
    }),
  });
  if (finished !== true) {
    logWarn("reminder_delivery_lease_lost", { deliveryId: claim.delivery_id, memberId: member.id, channel });
    return false;
  }

  if (sendError) {
    logWarn("reminder_delivery_failed", {
      deliveryId: claim.delivery_id,
      memberId: member.id,
      reminderType,
      channel,
      errorCode: sendError.code ?? "PROVIDER_SEND_FAILED",
      ambiguous: Boolean(sendError.deliveryUnknown),
    });
    return false;
  }

  if (reminderType === "renewal_3day") {
    try {
      await markThreeDayReminderSent(env, member.id, member.ownerUserId);
    } catch {
      logWarn("reminder_status_projection_failed", { memberId: member.id, channel });
    }
  }
  logInfo("reminder_delivery_sent", { deliveryId: claim.delivery_id, memberId: member.id, reminderType, channel });
  return true;
}

function createDueDayReminderText(member, today = isoDateInTimeZone()) {
  const balanceNotice = member.balanceAmount > 0
    ? ` There is also an outstanding balance of ₹${Number(member.balanceAmount).toLocaleString("en-IN", { maximumFractionDigits: 0 })}.`
    : "";
  const dueText = member.membershipDue < today
    ? `your Fitness World membership expired on ${member.membershipDue}`
    : `your Fitness World membership expires today (${member.membershipDue})`;
  return `Hi ${member.name}, ${dueText}.${balanceNotice} Please contact your trainer about the next plan. - Fitness World`;
}

async function markThreeDayReminderSent(env, memberId, ownerUserId) {
  await supabaseJson(env, `/members?id=eq.${encodeURIComponent(memberId)}&owner_user_id=eq.${encodeURIComponent(ownerUserId)}`, {
    method: "PATCH",
    body: JSON.stringify({ sms_sent_3days: true }),
  });
}

async function keepSupabaseAlive(env) {
  // Ping Supabase
  try {
    await supabaseJson(env, "/members?select=id&limit=1");
  } catch (err) {
    logWarn("keep_supabase_alive_failed", { error: err instanceof Error ? err.message : String(err) });
  }

}

async function recordMessageEvent(env, ownerUserId, memberId, channel, outcome, providerRequestId, errorCode) {
  try {
    await supabaseJson(env, "/rpc/record_notification_message_event", {
      method: "POST",
      body: JSON.stringify({
        p_owner_user_id: ownerUserId,
        p_member_id: memberId,
        p_channel: channel,
        p_outcome: outcome,
        p_provider_request_id: providerRequestId,
        p_error_code: errorCode,
      }),
    });
  } catch (error) {
    // Sending has already happened; a ledger write failure must not invite a duplicate retry.
    logWarn("manual_message_ledger_write_failed", {
      memberId,
      channel,
      outcome,
      errorCode: error instanceof ApiError ? error.code : "MESSAGE_LEDGER_WRITE_FAILED",
    });
  }
}

async function sendTwilioSms(accountSid, authToken, fromNumber, targetPhone, message) {
  let formattedPhone = targetPhone.replace(/\D/g, "");
  if (!formattedPhone.startsWith("+")) {
    if (formattedPhone.length === 10) {
      formattedPhone = "+91" + formattedPhone;
    } else {
      formattedPhone = "+" + formattedPhone;
    }
  }

  const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const formData = new URLSearchParams();
  formData.append("From", fromNumber);
  formData.append("To", formattedPhone);
  formData.append("Body", message);

  const authHeader = "Basic " + btoa(`${accountSid}:${authToken}`);

  let response;
  try {
    response = await fetch(twilioUrl, {
      method: "POST",
      headers: {
        "Authorization": authHeader,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: formData.toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    const error = new ApiError(503, "SMS_DELIVERY_UNKNOWN", "SMS provider response was not received");
    error.deliveryUnknown = true;
    throw error;
  }

  const payload = await safeJson(response);
  if (!response.ok) {
    const error = new ApiError(response.status >= 500 ? 503 : 502, "TWILIO_SMS_REJECTED", `Twilio rejected the SMS request (${response.status})`);
    error.deliveryUnknown = response.status >= 500;
    throw error;
  }

  return payload.sid ?? "sent";
}

async function smsCredentialKey(env) {
  const secret = env.SMS_CREDENTIALS_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
  if (!secret) throw new ApiError(503, "SMS_KEY_UNAVAILABLE", "SMS credential storage is unavailable.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encryptSmsGate(env, credentials, owner) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(owner) },
    await smsCredentialKey(env), new TextEncoder().encode(JSON.stringify(credentials)));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted)));
}

async function workspaceSmsGate(env, owner) {
  if (!owner) return null;
  const rows = await supabaseJson(env, `/gym_smsgate_settings?select=encrypted_credentials&workspace_owner_user_id=eq.${encodeURIComponent(owner)}&limit=1`);
  if (!rows?.[0]?.encrypted_credentials) return null;
  try {
    const bytes = Uint8Array.from(atob(rows[0].encrypted_credentials), c => c.charCodeAt(0));
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(owner) },
      await smsCredentialKey(env), bytes.slice(12));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch { throw new ApiError(503, "SMSGATE_CREDENTIALS_UNAVAILABLE", "Saved SMSGate credentials cannot be read."); }
}

async function sendSms(env, phone, message, deliveryId = null, owner = null) {
  let settings = await getSystemSettings(env);
  const scoped = await workspaceSmsGate(env, owner);
  if (scoped) settings = { ...settings, sms_provider: "smsgate", smsgate_username: scoped.username,
    smsgate_password: scoped.password, smsgate_device_id: scoped.deviceId };
  if (settings.sms_enabled === "false") {
    logInfo("sms_disabled_skipping", {});
    return "skipped_disabled";
  }

  const smsProvider = settings.sms_provider || "fast2sms";
  const smsgateUsername = settings.smsgate_username || env.SMSGATE_USERNAME;
  const smsgatePassword = settings.smsgate_password || env.SMSGATE_PASSWORD;
  const smsgateDeviceId = settings.smsgate_device_id || env.SMSGATE_DEVICE_ID;
  const fast2SmsKey = settings.fast2sms_api_key || env.FAST2SMS_API_KEY;
  const twilioSid = settings.twilio_account_sid || env.TWILIO_ACCOUNT_SID;
  const twilioToken = settings.twilio_auth_token || env.TWILIO_AUTH_TOKEN;
  const twilioFrom = settings.twilio_from_number || env.TWILIO_FROM_NUMBER;

  const hasFast2Sms = Boolean(fast2SmsKey);
  const hasTwilio = Boolean(twilioSid && twilioToken && twilioFrom);

  if (smsProvider !== "smsgate" && !hasFast2Sms && !hasTwilio) {
    throw new ApiError(503, "SMS_NOT_CONFIGURED", "The selected SMS provider is not configured.");
  }

  const cleanPhone = phone.replace(/\D/g, "");
  const targetPhone = cleanPhone.slice(-10);
  if (targetPhone.length !== 10) {
    throw new ApiError(400, "INVALID_PHONE", `Phone number must be a valid 10-digit number (got: ${phone})`);
  }

  if (smsProvider === "smsgate") {
    if (!smsgateUsername || !smsgatePassword || !smsgateDeviceId) throw new ApiError(503, "SMS_NOT_CONFIGURED", "SMSGate username, password and device ID are required.");
    let response;
    try {
      response = await fetch("https://api.sms-gate.app/3rdparty/v1/messages", { method: "POST",
        headers: { Authorization: `Basic ${btoa(`${smsgateUsername}:${smsgatePassword}`)}`, "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumbers: [`+91${targetPhone}`], deviceId: smsgateDeviceId, textMessage: { text: message }, ...(deliveryId ? { ttl: 3600 } : {}) }),
        signal: AbortSignal.timeout(15_000) });
    } catch { const error = new ApiError(503, "SMS_DELIVERY_UNKNOWN", "SMSGate response was not received"); error.deliveryUnknown = true; throw error; }
    const payload = await safeJson(response);
    if (!response.ok || payload?.error) throw new ApiError(response.status >= 500 ? 503 : 502, "SMSGATE_REJECTED", "SMSGate rejected the SMS request");
    return payload?.id ?? payload?.messageId ?? "sent";
  }

  // Helper to send via Fast2SMS
  const tryFast2Sms = async () => {
    if (!hasFast2Sms) throw new Error("Fast2SMS not configured");
    let response;
    try {
      response = await fetch("https://www.fast2sms.com/dev/bulkV2", {
        method: "POST",
        headers: {
          authorization: fast2SmsKey,
          "Content-Type": "application/json",
          ...(deliveryId ? { "X-F2S-Duplicate-Key": `fitness-world-receipt-${deliveryId}` } : {}),
        },
        body: JSON.stringify({
          route: "q",
          message,
          language: "english",
          numbers: targetPhone,
          flash: 0,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      const error = new ApiError(503, "SMS_DELIVERY_UNKNOWN", "SMS provider response was not received");
      error.deliveryUnknown = true;
      throw error;
    }

    const payload = await safeJson(response);
    if (!response.ok || payload?.return !== true) {
      const errorMsg = typeof payload?.message === "string"
        ? payload.message
        : Array.isArray(payload?.message)
          ? payload.message.join(", ")
          : `Fast2SMS request failed (Status: ${response.status})`;
      const error = new ApiError(response.status >= 500 ? 503 : 502, "FAST2SMS_REJECTED", errorMsg);
      error.deliveryUnknown = response.status >= 500;
      throw error;
    }
    return payload.request_id ?? "sent";
  };

  // Helper to send via Twilio
  const tryTwilio = async () => {
    if (!hasTwilio) throw new Error("Twilio not configured");
    return await sendTwilioSms(twilioSid, twilioToken, twilioFrom, targetPhone, message);
  };

  if (smsProvider === "twilio") {
    try {
      return await tryTwilio();
    } catch (err) {
      if (err.deliveryUnknown) throw err;
      logWarn("twilio_sms_rejected_trying_fast2sms", { errorCode: err.code ?? "TWILIO_SMS_REJECTED" });
      if (hasFast2Sms) {
        return await tryFast2Sms();
      }
      throw err;
    }
  } else {
    // Default to Fast2SMS with Twilio as fallback
    try {
      return await tryFast2Sms();
    } catch (err) {
      if (err.deliveryUnknown) throw err;
      logWarn("fast2sms_rejected_trying_twilio", { errorCode: err.code ?? "FAST2SMS_REJECTED" });
      if (hasTwilio) {
        return await tryTwilio();
      }
      throw err;
    }
  }
}

async function sendWhatsApp(env, phone, message, deliveryId = null, requiredProvider = null, receipt = null) {
  const settings = await getSystemSettings(env);
  if (settings.whatsapp_enabled === "false") {
    logInfo("whatsapp_disabled_skipping", {});
    return "skipped_disabled";
  }
  
  const provider = resolveWhatsappProvider(settings, env);
  if (requiredProvider && provider !== requiredProvider) {
    const error = new ApiError(503, "WHATSAPP_GATEWAY_REQUIRED", "The gym’s WhatsApp gateway is unavailable");
    error.deliveryRetryable = true;
    throw error;
  }
  if (provider === "none") {
    const error = new ApiError(503, "WHATSAPP_NOT_CONFIGURED", "WhatsApp alerts are disabled or not configured");
    error.deliveryRetryable = Boolean(deliveryId);
    throw error;
  }

  const cleanPhone = String(phone ?? "").replace(/\D/g, "");
  const targetPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
  if (!/^[1-9]\d{7,14}$/.test(targetPhone)) {
    throw new ApiError(400, "INVALID_PHONE", "Phone number must be a valid 10 to 15 digit international number.");
  }
  const formattedPhone = targetPhone;

  if (provider === "self_hosted") {
    const waGatewayUrl = resolveWaGatewayUrl(settings, env);
    const waGatewayToken = resolveWaGatewayToken(settings, env);
    
    if (!waGatewayUrl || !waGatewayToken) {
      const error = new ApiError(503, "WHATSAPP_NOT_CONFIGURED", "Self-hosted WhatsApp URL or Token is not configured");
      error.deliveryRetryable = Boolean(deliveryId);
      throw error;
    }

    const requestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${waGatewayToken}`,
      },
      body: JSON.stringify({ to: formattedPhone, message, ...(deliveryId ? { idempotencyKey: deliveryId } : {}), ...(receipt ? { receipt } : {}) }),
      signal: AbortSignal.timeout(45_000),
    };
    let response;
    let payload;
    // Automated reminders carry a stable outbox ID. Repeating the same request is safe
    // because the gateway persists and deduplicates that key before calling WhatsApp.
    const attempts = deliveryId ? 2 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        response = await fetch(`${waGatewayUrl}${receipt ? "/send-receipt" : "/send"}`, requestInit);
        payload = await safeJson(response);
      } catch {
        if (deliveryId && attempt + 1 < attempts) continue;
        const error = new ApiError(503, deliveryId ? "WHATSAPP_GATEWAY_UNAVAILABLE" : "WHATSAPP_DELIVERY_UNKNOWN", "WhatsApp gateway did not return a delivery result");
        if (deliveryId) error.deliveryRetryable = true;
        else error.deliveryUnknown = true;
        throw error;
      }

      if (response.ok && payload?.success === true) return payload.messageId ?? "sent";
      if (receipt && response.status === 404) {
        const error = new ApiError(503, "WHATSAPP_PDF_GATEWAY_UNAVAILABLE", "The gym gateway needs its PDF receipt update.");
        error.deliveryRetryable = true;
        throw error;
      }
      const disconnected = payload?.code === "WHATSAPP_GATEWAY_NOT_CONNECTED";
      const gatewayPending = payload?.code === "WHATSAPP_DELIVERY_PENDING";
      if (disconnected || gatewayPending || (deliveryId && payload?.retryable === true)) {
        const error = new ApiError(503, payload.code, "WhatsApp gateway is reconnecting. GymOS will retry this reminder.");
        error.deliveryRetryable = Boolean(deliveryId);
        error.deliveryUnknown = !deliveryId;
        throw error;
      }
      if (payload?.code === "WHATSAPP_DELIVERY_RESULT_UNKNOWN") {
        const error = new ApiError(503, "WHATSAPP_DELIVERY_RESULT_UNKNOWN", "The gateway cannot confirm whether WhatsApp accepted this message");
        error.deliveryUnknown = true;
        throw error;
      }
      const error = new ApiError(response.status >= 500 ? 503 : 502, "WHATSAPP_SEND_REJECTED", "WhatsApp provider rejected the reminder");
      error.deliveryUnknown = response.status >= 500;
      throw error;
    }
  }

  // Fallback to UltraMsg
  const waInstanceId = settings.whatsapp_instance_id || env.WHATSAPP_INSTANCE_ID;
  const waToken = settings.whatsapp_token || env.WHATSAPP_TOKEN;
  if (!waInstanceId || !waToken) {
    const error = new ApiError(503, "WHATSAPP_NOT_CONFIGURED", "WhatsApp instance ID or token is not configured");
    error.deliveryRetryable = Boolean(deliveryId);
    throw error;
  }

  const params = new URLSearchParams({
    token: waToken,
    to: formattedPhone,
    body: message,
    priority: "10"
  });

  let response;
  try {
    response = await fetch(`https://api.ultramsg.com/${encodeURIComponent(waInstanceId)}/messages/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: params.toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    const error = new ApiError(503, "WHATSAPP_DELIVERY_UNKNOWN", "WhatsApp provider response was not received");
    error.deliveryUnknown = true;
    throw error;
  }

  const payload = await safeJson(response);
  if (!response.ok || (payload?.sent !== "true" && payload?.sent !== true)) {
    const error = new ApiError(response.status >= 500 ? 503 : 502, "WHATSAPP_SEND_REJECTED", "WhatsApp provider rejected the reminder");
    error.deliveryUnknown = response.status >= 500;
    throw error;
  }

  return payload.id ?? "sent";
}

function createReminderText(member, today = isoDateInTimeZone()) {
  const balanceNotice = member.balanceAmount > 0
    ? ` There is also an outstanding balance of ₹${Number(member.balanceAmount).toLocaleString("en-IN", { maximumFractionDigits: 0 })}.`
    : "";
  const daysUntilDue = Math.round((Date.parse(`${member.membershipDue}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / ONE_DAY_MS);
  const timing = daysUntilDue < 0
    ? `your Fitness World membership ended on ${member.membershipDue}`
    : daysUntilDue === 0
      ? `your Fitness World membership ends today (${member.membershipDue})`
      : daysUntilDue === 1
        ? `your Fitness World membership ends tomorrow (${member.membershipDue})`
        : `your Fitness World membership ends in ${daysUntilDue} days on ${member.membershipDue}`;
  return `Hi ${member.name}, ${timing}.${balanceNotice} Please contact your trainer about the next plan. - Fitness World`;
}

async function countRows(env, table, filters = []) {
  const params = new URLSearchParams({ select: "id" });
  for (const [column, value] of filters) params.append(column, value);

  const response = await supabaseRaw(env, `/${table}?${params.toString()}`, {
    method: "HEAD",
    headers: { Prefer: "count=exact" },
  });
  const contentRange = response.headers.get("content-range") ?? "";
  const total = contentRange.split("/")[1];
  const parsed = total && total !== "*" ? Number(total) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

async function supabaseJson(env, path, init = {}) {
  const response = await supabaseRaw(env, path, init);
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  return JSON.parse(text);
}

async function supabaseJsonAll(env, path, init = {}) {
  const queryIndex = path.indexOf("?");
  const pathname = queryIndex >= 0 ? path.slice(0, queryIndex) : path;
  const baseParams = new URLSearchParams(queryIndex >= 0 ? path.slice(queryIndex + 1) : "");
  baseParams.delete("offset");
  baseParams.delete("limit");

  const pageSize = 500;
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const pageParams = new URLSearchParams(baseParams);
    pageParams.set("offset", String(offset));
    pageParams.set("limit", String(pageSize));
    const page = await supabaseJson(env, `${pathname}?${pageParams.toString()}`, init);
    if (!Array.isArray(page)) {
      throw new ApiError(502, "INVALID_SUPABASE_LIST", "Database returned an unexpected list response");
    }
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

async function supabaseAuthAdminJson(env, path, init = {}) {
  const serviceKey = supabaseServiceKey(env);
  const headers = new Headers(init.headers);
  headers.set("apikey", serviceKey);
  headers.set("Authorization", `Bearer ${serviceKey}`);
  if (init.body) headers.set("Content-Type", "application/json");

  const response = await fetch(`${supabaseUrl(env)}/auth/v1/admin${path}`, {
    ...init,
    headers,
  });

  if (response.status === 204) return null;
  const payload = await safeJson(response);
  if (!response.ok) {
    throw new ApiError(response.status, payload?.code ?? "SUPABASE_AUTH_ADMIN_FAILED", payload?.message ?? "Supabase Auth admin request failed");
  }
  return payload;
}

export async function supabaseRaw(env, path, init = {}, retries = /^(GET|HEAD)$/i.test(init.method ?? "GET") ? 2 : 0) {
  const serviceKey = supabaseServiceKey(env);
  const headers = new Headers(init.headers);
  headers.set("apikey", serviceKey);
  headers.set("Authorization", `Bearer ${serviceKey}`);
  if (init.body) headers.set("Content-Type", "application/json");

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(`${supabaseUrl(env)}/rest/v1${path}`, {
        ...init,
        headers,
      });

      // A write may already be committed when the connection fails.
      if (!response.ok && response.status >= 500 && attempt < retries) {
        const delay = (attempt + 1) * 1000; // 1s, 2s
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }

      if (!response.ok) {
        const payload = await safeJson(response);
        throw new ApiError(response.status, payload?.code ?? "SUPABASE_REQUEST_FAILED", payload?.message ?? "Supabase request failed");
      }

      return response;
    } catch (err) {
      // Network errors (connection refused, timeout) — retry if attempts remain
      if (err instanceof ApiError) throw err; // Don't retry known API errors
      lastError = err;
      if (attempt < retries) {
        const delay = (attempt + 1) * 1000;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  throw lastError ?? new ApiError(503, "SUPABASE_UNAVAILABLE", "Supabase is not responding");
}

async function safeJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function supabaseUrl(env) {
  if (!env.SUPABASE_URL) {
    throw new ApiError(500, "SUPABASE_URL_MISSING", "Supabase URL is not configured");
  }
  return env.SUPABASE_URL.replace(/\/$/, "");
}

function supabaseServiceKey(env) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_SECRET_KEY;
  if (!key) {
    throw new ApiError(500, "SUPABASE_SERVICE_KEY_MISSING", "Supabase service key is not configured");
  }
  return key;
}

function supabasePublishableKey(env) {
  const key = env.SUPABASE_ANON_KEY ?? env.SUPABASE_PUBLISHABLE_KEY;
  if (!key) {
    throw new ApiError(500, "SUPABASE_ANON_KEY_MISSING", "Supabase publishable key is not configured");
  }
  return key;
}

function validateMemberProfile(body, optionalConsent = false) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(400, "INVALID_MEMBER_INPUT", "Member details must be an object");
  }
  for (const [camelCaseKey, snakeCaseKey, label] of [
    ["smsReceiptOptIn", "sms_receipt_opt_in", "SMS"],
    ["emailReceiptOptIn", "email_receipt_opt_in", "Email"],
  ]) {
    const requested = memberBooleanInput(body, camelCaseKey, snakeCaseKey);
    if (requested !== undefined && typeof requested !== "boolean") {
      throw new ApiError(400, "INVALID_INPUT", `${label} receipt consent must be true or false`);
    }
    if (requested === true) {
      throw new ApiError(400, "RECEIPT_CHANNEL_UNAVAILABLE", "Payment receipts are sent by WhatsApp PDF only");
    }
  }
  function memberConsent(key, legacyKey, label) {
    const value = memberBooleanInput(body, key, legacyKey);
    return value === undefined && optionalConsent ? undefined : optionalBoolean(value, label);
  }
  const input = {
    name: requiredString(body.name, "name"),
    phone: requiredString(body.phone, "phone"),
    email: optionalText(body.email)?.toLowerCase(),
    age: requiredNumber(body.age, "age", 12, 90),
    gender: assertEnum(body.gender, GENDERS, "gender"),
    weightKg: requiredNumber(body.weightKg ?? body.weight_kg, "weight", 20, 250),
    heightCm: requiredNumber(body.heightCm ?? body.height_cm, "height", 90, 240),
    goal: assertEnum(body.goal, GOALS, "goal"),
    goalOther: optionalText(body.goalOther ?? body.goal_other),
    healthProblem: optionalText(body.healthProblem ?? body.health_problem),
    specialInstruction: optionalText(body.specialInstruction ?? body.special_instruction),
    warmupExercises: optionalText(body.warmupExercises ?? body.warmup_exercises),
    flexibilityTraining: optionalText(body.flexibilityTraining ?? body.flexibility_training),
    cardioTraining: optionalText(body.cardioTraining ?? body.cardio_training),
    avatar: typeof body.avatar === "string" ? body.avatar : undefined,
    trainingType: assertEnum(body.trainingType ?? body.training_type ?? "General", TRAINING_TYPES, "training type"),
    address: typeof body.address === "string" ? body.address.trim() : "",
    smsReminderOptIn: memberConsent("smsReminderOptIn", "sms_reminder_opt_in", "SMS reminder consent"),
    whatsappReminderOptIn: memberConsent("whatsappReminderOptIn", "whatsapp_reminder_opt_in", "WhatsApp reminder consent"),
    whatsappReceiptOptIn: memberConsent("whatsappReceiptOptIn", "whatsapp_receipt_opt_in", "WhatsApp receipt consent"),
    smsReceiptOptIn: false,
    emailReceiptOptIn: false,
  };

  if (!/^\d{10}$/.test(input.phone)) {
    throw new ApiError(400, "INVALID_PHONE", "Phone number must be 10 digits");
  }
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
    throw new ApiError(400, "INVALID_MEMBER_EMAIL", "Enter a valid member email address.");
  }
  if (input.goal === "Other" && !input.goalOther?.trim()) {
    throw new ApiError(400, "GOAL_DESCRIPTION_REQUIRED", "Describe the member’s goal");
  }

  return input;
}

export function validateMemberInput(body) {
  const input = {
    ...validateMemberProfile(body),
    joinDate: requiredDate(body.joinDate ?? body.join_date, "join date"),
    planType: assertEnum(body.planType ?? body.plan_type, PLAN_TYPES, "plan type"),
    membershipStart: requiredDate(body.membershipStart ?? body.membership_start, "membership start"),
    membershipDue: requiredDate(body.membershipDue ?? body.membership_due, "membership due"),
    feesAmount: requiredNumber(body.feesAmount ?? body.fees_amount, "fees amount", 0),
    paymentStatus: assertEnum(body.paymentStatus ?? body.payment_status, PAYMENT_STATUSES, "payment status"),
    initialPaymentMethod: assertEnum(body.initialPaymentMethod ?? body.initial_payment_method ?? "Cash", PAYMENT_METHODS, "initial payment method"),
    partialPaidAmount: body.partialPaidAmount !== undefined || body.partial_paid_amount !== undefined
      ? requiredNumber(body.partialPaidAmount ?? body.partial_paid_amount, "partial paid amount", 0)
      : 0,
    balanceAmount: body.balanceAmount !== undefined || body.balance_amount !== undefined
      ? requiredNumber(body.balanceAmount ?? body.balance_amount, "balance amount", 0)
      : 0,
  };

  if (input.planType === "Custom") {
    assertDueDateOrder(input.membershipStart, input.membershipDue);
  } else {
    input.membershipDue = calculatePlanDueDate(input.membershipStart, input.planType);
  }

  if (input.paymentStatus === "Partially Paid") {
    if (input.partialPaidAmount < 1) {
      throw new ApiError(400, "INVALID_PARTIAL_AMOUNT", "Partial amount must be at least 1");
    }
    if (input.partialPaidAmount >= input.feesAmount) {
      throw new ApiError(400, "INVALID_PARTIAL_AMOUNT", "Partial amount must be less than fees; use Paid if fully settled");
    }
  }
  return normalizeMemberPayment(input);
}

export function validateMemberUpdateInput(body) {
  return validateMemberProfile(body, true);
}

function validateMemberBatchInput(body) {
  if (!Array.isArray(body) || body.length !== 2) {
    throw new ApiError(400, "INVALID_MEMBER_BATCH", "Add both people in a couple together");
  }
  const inputs = body.map(validateMemberInput);
  if (inputs.some((input) => input.trainingType !== "Couple")) {
    throw new ApiError(400, "INVALID_MEMBER_BATCH", "Bulk member creation is for couple memberships");
  }
  return inputs;
}

function validateGymClosureInput(body) {
  const closureDate = requiredDate(body.closureDate ?? body.closure_date, "closure date");
  const name = requiredString(body.name, "closure name");
  if (name.length > 80) {
    throw new ApiError(400, "INVALID_GYM_CLOSURE", "Closure name must be 80 characters or fewer.");
  }
  return { closureDate, name };
}

function validateRenewInput(body) {
  const input = {
    membershipStart: requiredDate(body.membershipStart ?? body.membership_start, "membership start"),
    membershipDue: requiredDate(body.membershipDue ?? body.membership_due, "membership due"),
    feesAmount: requiredNumber(body.feesAmount ?? body.fees_amount, "fees amount", 0),
    planType: body.planType ?? body.plan_type ? assertEnum(body.planType ?? body.plan_type, PLAN_TYPES, "plan type") : undefined,
    paymentStatus: assertEnum(body.paymentStatus ?? body.payment_status ?? "Pending", PAYMENT_STATUSES, "payment status"),
    paymentMethod: assertEnum(body.paymentMethod ?? body.payment_method ?? "Cash", PAYMENT_METHODS, "payment method"),
    partialPaidAmount: body.partialPaidAmount !== undefined || body.partial_paid_amount !== undefined
      ? requiredNumber(body.partialPaidAmount ?? body.partial_paid_amount, "partial paid amount", 0)
      : 0,
    idempotencyKey: body.idempotencyKey === undefined ? undefined : assertUuid(body.idempotencyKey, "renewal request key"),
  };
  assertDueDateOrder(input.membershipStart, input.membershipDue);
  if (input.paymentStatus === "Partially Paid" && input.partialPaidAmount >= input.feesAmount) {
    throw new ApiError(400, "INVALID_PARTIAL_AMOUNT", "Partial amount must be less than fees; use Paid if fully settled");
  }
  if (input.paymentStatus === "Partially Paid" && input.partialPaidAmount < 1) {
    throw new ApiError(400, "INVALID_PARTIAL_AMOUNT", "Partial amount must be at least 1");
  }
  return { ...input, ...normalizeMemberPayment(input) };
}

export function validatePaymentReceiptInput(body) {
  const receiptNo = optionalText(body.receiptNo ?? body.receipt_no);
  if (receiptNo && !/^[A-Za-z0-9/_-]{3,40}$/.test(receiptNo)) {
    throw new ApiError(400, "INVALID_RECEIPT_NO", "Receipt number can use letters, numbers, slash, underscore, or dash");
  }

  const note = optionalText(body.note);
  if (note && note.length > 180) {
    throw new ApiError(400, "INVALID_PAYMENT_NOTE", "Payment note must be 180 characters or less");
  }

  return {
    paidOn: requiredDate(body.paidOn ?? body.paid_on, "payment date"),
    amount: requiredNumber(body.amount, "payment amount", 1, 1_000_000),
    method: assertEnum(body.method, PAYMENT_METHODS, "payment method"),
    note: note ?? "",
    receiptNo,
    idempotencyKey: assertUuid(body.idempotencyKey, "payment request key", "INVALID_PAYMENT_REQUEST_KEY"),
  };
}

function assertDueDateOrder(startDate, dueDate) {
  if (dueDate < startDate) {
    throw new ApiError(400, "INVALID_MEMBERSHIP_DATES", "Due date must be on or after the start date");
  }
}

function calculatePlanDueDate(startDate, planType) {
  const months = FIXED_PLAN_MONTHS.get(planType);
  if (!months) {
    return startDate;
  }
  return addCalendarMonthsIso(startDate, months);
}

function addCalendarMonthsIso(startDate, months) {
  const [year, month, day] = startDate.split("-").map(Number);
  const targetMonth = month - 1 + months;
  const targetYear = year + Math.floor(targetMonth / 12);
  const targetMonthIndex = targetMonth % 12;
  const targetDay = Math.min(day, daysInUtcMonth(targetYear, targetMonthIndex));
  return `${targetYear}-${String(targetMonthIndex + 1).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`;
}

function daysInUtcMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function validateAttendanceInput(body) {
  return {
    memberId: assertUuid(body.memberId ?? body.member_id, "member id"),
    visitDate: requiredDate(body.visitDate ?? body.visit_date, "visit date"),
    weightKg: body.weightKg === undefined && body.weight_kg === undefined ? undefined : requiredNumber(body.weightKg ?? body.weight_kg, "weight", 20, 250),
  };
}

function validateSmsInput(body) {
  const message = requiredString(body.message, "message");
  if (message.length < 12 || message.length > 320) {
    throw new ApiError(400, "INVALID_SMS_MESSAGE", "SMS message must be 12 to 320 characters");
  }
  const type = body.type;
  if (type && type !== "sms" && type !== "whatsapp" && type !== "both") {
    throw new ApiError(400, "INVALID_MESSAGE_TYPE", "Type must be sms, whatsapp or both");
  }
  return {
    memberId: assertUuid(body.memberId ?? body.member_id, "member id"),
    message,
    type: type || "both",
  };
}

function validateSmsMemberInput(body) {
  return {
    memberId: assertUuid(body.memberId ?? body.member_id, "member id"),
  };
}

function generateReceiptNo(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `FW-R-${stamp}-${suffix}`;
}

function normalizeMemberPayment(input) {
  const feesAmount = Math.max(0, Number(input.feesAmount) || 0);
  if (feesAmount === 0 || input.paymentStatus === "Paid") {
    return { ...input, feesAmount, paymentStatus: "Paid", partialPaidAmount: feesAmount, balanceAmount: 0 };
  }
  if (input.paymentStatus === "Pending") {
    return { ...input, feesAmount, partialPaidAmount: 0, balanceAmount: feesAmount };
  }
  const collected = Math.min(Math.max(0, Number(input.partialPaidAmount) || 0), feesAmount);
  if (collected === 0) return { ...input, feesAmount, paymentStatus: "Pending", partialPaidAmount: 0, balanceAmount: feesAmount };
  if (collected >= feesAmount) return { ...input, feesAmount, paymentStatus: "Paid", partialPaidAmount: feesAmount, balanceAmount: 0 };
  return { ...input, feesAmount, partialPaidAmount: collected, balanceAmount: feesAmount - collected };
}

function membershipStatusForDates(dueDate, paymentStatus, currentStatus, startDate = isoDateInTimeZone()) {
  if (currentStatus === "Deleted" || currentStatus === "Suspended") return currentStatus;
  const today = isoDateInTimeZone();
  if (startDate > today) return "Scheduled";
  if (dueDate < today || (dueDate === today && paymentStatus !== "Paid")) return "Expired";
  return "Active";
}

export function memberProfileToDb(input) {
  return {
    name: input.name,
    phone: input.phone,
    ...(input.email !== undefined ? { email: input.email?.trim().toLowerCase() || null } : {}),
    age: input.age,
    gender: input.gender,
    weight_kg: input.weightKg,
    height_cm: input.heightCm,
    goal: input.goal,
    goal_other: input.goalOther ?? null,
    health_problem: input.healthProblem ?? null,
    special_instruction: input.specialInstruction ?? null,
    warmup_exercises: input.warmupExercises ?? null,
    flexibility_training: input.flexibilityTraining ?? null,
    cardio_training: input.cardioTraining ?? null,
    avatar: input.avatar ?? null,
    training_type: input.trainingType,
    address: input.address,
    sms_reminder_opt_in: input.smsReminderOptIn,
    whatsapp_reminder_opt_in: input.whatsappReminderOptIn,
    whatsapp_receipt_opt_in: input.whatsappReceiptOptIn,
    sms_receipt_opt_in: input.smsReceiptOptIn,
    email_receipt_opt_in: input.emailReceiptOptIn,
  };
}

function memberInputToDb(input) {
  return {
    ...memberProfileToDb(input),
    join_date: input.joinDate,
    plan_type: input.planType,
    membership_start: input.membershipStart,
    membership_due: input.membershipDue,
    fees_amount: input.feesAmount,
    payment_status: input.paymentStatus,
    partial_paid_amount: input.partialPaidAmount,
    balance_amount: input.balanceAmount,
  };
}

function mapMember(row) {
  return {
    id: row.id,
    regNo: row.reg_no,
    name: row.name,
    phone: row.phone,
    email: row.email ?? undefined,
    age: row.age,
    gender: row.gender,
    joinDate: row.join_date,
    weightKg: Number(row.weight_kg),
    heightCm: Number(row.height_cm),
    bmi: Number(row.bmi),
    goal: row.goal,
    goalOther: row.goal_other ?? undefined,
    healthProblem: row.health_problem ?? undefined,
    specialInstruction: row.special_instruction ?? undefined,
    warmupExercises: row.warmup_exercises ?? undefined,
    flexibilityTraining: row.flexibility_training ?? undefined,
    cardioTraining: row.cardio_training ?? undefined,
    planType: row.plan_type,
    membershipStart: row.membership_start,
    membershipDue: row.membership_due,
    feesAmount: Number(row.fees_amount),
    paymentStatus: row.payment_status,
    status: row.status,
    smsSent3days: row.sms_sent_3days,
    smsReminderOptIn: row.sms_reminder_opt_in ?? false,
    whatsappReminderOptIn: row.whatsapp_reminder_opt_in ?? false,
    whatsappReceiptOptIn: row.whatsapp_receipt_opt_in ?? false,
    smsReceiptOptIn: row.sms_receipt_opt_in ?? false,
    emailReceiptOptIn: row.email_receipt_opt_in ?? false,
    previousAccessUntil: row.previous_access_until ?? undefined,
    smsReminderConsentAt: row.sms_reminder_consent_at ?? undefined,
    whatsappReminderConsentAt: row.whatsapp_reminder_consent_at ?? undefined,
    ownerUserId: row.owner_user_id ?? undefined,
    avatar: row.avatar ?? undefined,
    trainingType: row.training_type,
    address: row.address,
    partialPaidAmount: Number(row.partial_paid_amount || 0),
    openingBalanceAmount: Number(row.opening_balance_amount || 0),
    balanceAmount: Number(row.balance_amount || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPaymentReceipt(row) {
  return {
    id: row.id,
    memberId: row.member_id,
    receiptNo: row.receipt_no,
    paidOn: row.paid_on,
    membershipStart: row.membership_start ?? undefined,
    amount: Number(row.amount || 0),
    openingBalanceAmount: Number(row.opening_balance_amount || 0),
    method: row.method,
    note: row.note || "",
    deliveryStatus: row.payment_receipt_deliveries?.status,
    deliveryError: row.payment_receipt_deliveries?.last_error_code ?? undefined,
    deliveryChannels: Array.isArray(row.payment_receipt_channel_deliveries)
      ? row.payment_receipt_channel_deliveries.map((delivery) => ({
        channel: delivery.channel,
        status: delivery.status,
        error: delivery.last_error_code ?? undefined,
      }))
      : [],
    createdAt: row.created_at,
  };
}

function mapRenewalHistory(row) {
  return {
    id: row.id,
    memberId: row.member_id,
    oldPlanType: row.old_plan_type,
    newPlanType: row.new_plan_type,
    oldStartDate: row.old_start_date,
    oldDueDate: row.old_due_date,
    newStartDate: row.new_start_date,
    newDueDate: row.new_due_date,
    amount: Number(row.amount || 0),
    paymentStatus: row.payment_status,
    renewedOn: row.renewed_on,
    createdAt: row.created_at,
  };
}

function mapAttendance(row) {
  return {
    id: row.id,
    memberId: row.member_id,
    visitDate: row.visit_date,
    weightKg: row.weight_kg ?? undefined,
    createdAt: row.created_at,
  };
}

function requiredString(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError(400, "INVALID_INPUT", `${label} is required`);
  }
  return value.trim();
}

function optionalText(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optionalBoolean(value, label) {
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new ApiError(400, "INVALID_INPUT", `${label} must be true or false`);
  }
  return value;
}

function memberBooleanInput(body, camelCaseKey, snakeCaseKey) {
  return Object.prototype.hasOwnProperty.call(body, camelCaseKey) ? body[camelCaseKey] : body[snakeCaseKey];
}

function requiredNumber(value, label, min, max = Number.POSITIVE_INFINITY) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new ApiError(400, "INVALID_INPUT", `${label} is invalid`);
  }
  return number;
}

function requiredDate(value, label) {
  if (typeof value !== "string" || !isRealIsoDate(value)) {
    throw new ApiError(400, "INVALID_DATE", `${label} must use yyyy-mm-dd`);
  }
  return value;
}

function optionalDateParam(url, name) {
  const value = url.searchParams.get(name);
  return value === null || value === "" ? null : requiredDate(value, name);
}

function isRealIsoDate(value) {
  if (!ISO_DATE_RE.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function assertEnum(value, allowed, label) {
  if (typeof value !== "string" || !allowed.has(value)) {
    throw new ApiError(400, "INVALID_INPUT", `${label} is invalid`);
  }
  return value;
}

function assertUuid(value, label, code = "INVALID_ID") {
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new ApiError(400, code, `${label} is invalid`);
  }
  return value;
}

function numberParam(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : undefined;
}

function sortOrder(sort) {
  if (!sort) return "created_at.desc";
  const [rawColumn, rawDirection] = sort.split(":");
  const column = toDbColumn(rawColumn);
  const direction = rawDirection === "asc" ? "asc" : "desc";
  return `${column}.${direction}`;
}

function toDbColumn(column) {
  const columns = {
    regNo: "reg_no",
    joinDate: "join_date",
    weightKg: "weight_kg",
    heightCm: "height_cm",
    planType: "plan_type",
    membershipStart: "membership_start",
    membershipDue: "membership_due",
    feesAmount: "fees_amount",
    paymentStatus: "payment_status",
    createdAt: "created_at",
    updatedAt: "updated_at",
  };
  const safe = columns[column] ?? column;
  return /^[a-z_]+$/.test(safe) ? safe : "created_at";
}

function addDays(date, days) {
  return new Date(date.getTime() + days * ONE_DAY_MS);
}

function isoDateInTimeZone(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function jsonResponse(request, env, payload, status = 200, additionalHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders(request, env),
      ...additionalHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function errorResponse(request, env, error) {
  const apiError = error instanceof ApiError 
    ? error 
    : new ApiError(500, "INTERNAL_ERROR", error instanceof Error ? error.message : "Internal server error");
  if (!(error instanceof ApiError)) {
    logError("unhandled_request_error", error);
  }

  return jsonResponse(
    request,
    env,
    {
      success: false,
      error: {
        code: apiError.code,
        message: apiError.message,
      },
    },
    apiError.status,
    apiError.retryAfterSeconds ? { "Retry-After": String(apiError.retryAfterSeconds) } : {},
  );
}

function corsHeaders(request, env) {
  const origin = request.headers.get("origin") ?? "";
  const allowedOrigins = new Set(
    normalizeOrigins([
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      ...String(env.FRONTEND_URL ?? "").split(","),
      ...String(env.FRONTEND_URLS ?? "").split(","),
    ]),
  );

  const headers = {
    "Access-Control-Allow-Methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Authorization,Content-Type,Idempotency-Key",
    "Access-Control-Expose-Headers": "Retry-After",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };

  if (allowedOrigins.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function normalizeOrigins(origins) {
  return origins.map((origin) => origin.trim().replace(/\/$/, "")).filter(Boolean);
}

function addLog(level, event, message, details) {
  const timestamp = new Date().toISOString();
  logBuffer.unshift({ timestamp, level, event, message, details });
  if (logBuffer.length > 100) {
    logBuffer.pop();
  }
}

function logInfo(event, details = {}) {
  console.log(JSON.stringify({ level: "info", event, ...details }));
  addLog("info", event, "", details);
}

function logWarn(event, details = {}) {
  console.warn(JSON.stringify({ level: "warn", event, ...details }));
  addLog("warn", event, "", details);
}

function logError(event, error, details = {}) {
  const message = error instanceof Error ? error.message : "Unknown error";
  console.error(
    JSON.stringify({
      level: "error",
      event,
      message,
      ...details,
    }),
  );
  addLog("error", event, message, details);
}

async function getSystemSettings(env) {
  try {
    const rows = await supabaseJson(env, "/whatsapp_sessions?key=eq.system_config_settings&select=value");
    if (rows && rows[0] && rows[0].value) {
      return typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value;
    }
  } catch (err) {
    logError("get_system_settings_failed", err);
  }
  return {};
}

async function saveSystemSettings(env, settings) {
  const secretKeys = new Set([
    "whatsapp_gateway_token",
    "whatsapp_token",
    "fast2sms_api_key",
    "smsgate_username",
    "smsgate_password",
    "smsgate_device_id",
    "twilio_auth_token",
  ]);
  const keys = [
    "developer_alert_whatsapp",
    "sms_enabled",
    "whatsapp_enabled",
    "whatsapp_provider",
    "whatsapp_gateway_url",
    "whatsapp_gateway_token",
    "whatsapp_instance_id",
    "whatsapp_token",
    "fast2sms_api_key",
    "db_keep_alive_enabled",
    "sms_auto_reminder_paused",
    "whatsapp_auto_reminder_paused",
    "sms_provider",
    "smsgate_username",
    "smsgate_password",
    "smsgate_device_id",
    "twilio_account_sid",
    "twilio_auth_token",
    "twilio_from_number",
  ];

  const currentSettings = await getSystemSettings(env);
  const updatedSettings = { ...currentSettings };
  for (const key of keys) {
    if (settings[key] === undefined) continue;
    const rawValue = String(settings[key]).trim();
    if (key === "developer_alert_whatsapp" && rawValue) {
      const phone = normalizeTrainerWhatsAppPhone(rawValue);
      if (!phone) throw new ApiError(400, "INVALID_ALERT_PHONE", "Enter a valid Indian WhatsApp number.");
      updatedSettings[key] = phone;
      continue;
    }
    if (key === "whatsapp_gateway_url" && rawValue) {
      let parsedUrl;
      try {
        parsedUrl = new URL(rawValue);
      } catch {
        throw new ApiError(400, "INVALID_GATEWAY_URL", "Enter a valid http:// or https:// WhatsApp gateway URL");
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new ApiError(400, "INVALID_GATEWAY_URL", "WhatsApp gateway URL must use http:// or https://");
      }
      updatedSettings[key] = rawValue.replace(/\/$/, "");
      continue;
    }
    if (secretKeys.has(key) && rawValue === "") {
      continue;
    }
    updatedSettings[key] = rawValue;
  }

  await supabaseJson(env, "/whatsapp_sessions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Prefer": "resolution=merge-duplicates"
    },
    body: JSON.stringify({
      key: "system_config_settings",
      value: updatedSettings
    })
  });
}
