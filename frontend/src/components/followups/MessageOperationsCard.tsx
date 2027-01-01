import { Activity, AlertTriangle, CheckCircle2, Clock3, MessageCircle, RefreshCw, Settings2 } from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { api, isApiConfigured } from "../../lib/api";
import type { GatewayHealth, NotificationDeliverySummary } from "../../types";
import { Button } from "../ui/Button";

interface MessageOperationsCardProps {
  onOpenSettings: () => void;
}

type GatewayStatus = "connected" | "connecting" | "qr_ready" | "disconnected" | "unconfigured" | "unavailable";

function statusText(status: GatewayStatus): string {
  if (status === "connected") return "WhatsApp connected";
  if (status === "qr_ready") return "Scan QR to connect";
  if (status === "connecting") return "WhatsApp reconnecting";
  if (status === "unconfigured") return "WhatsApp not set up";
  if (status === "disconnected") return "WhatsApp disconnected";
  return "WhatsApp status unavailable";
}

function formatLastSent(value?: string | null): string {
  if (!value) return "No messages sent yet";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Last send time unavailable" : `Last sent ${date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

export function MessageOperationsCard({ onOpenSettings }: MessageOperationsCardProps) {
  const [summary, setSummary] = useState<NotificationDeliverySummary | null>(null);
  const [gatewayStatus, setGatewayStatus] = useState<GatewayStatus>("unconfigured");
  const [gatewayHealth, setGatewayHealth] = useState<GatewayHealth | null>(null);
  const [smsState, setSmsState] = useState("SMS status unavailable");
  const [loading, setLoading] = useState(isApiConfigured);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(async (isCurrent: () => boolean) => {
    if (!isApiConfigured) return;
    const [summaryResult, gatewayResult, healthResult] = await Promise.allSettled([
      api.notificationDeliverySummary(),
      api.getWhatsAppGatewayStatus(false),
      api.gatewayHealth(),
    ]);
    if (!isCurrent()) return;

    if (summaryResult.status === "fulfilled") {
      setSummary(summaryResult.value);
      setError(null);
    } else {
      setError("Message totals couldn’t load. Your member and payment records are safe.");
    }

    if (gatewayResult.status === "fulfilled") {
      const value = gatewayResult.value;
      const allowed = new Set<GatewayStatus>(["connected", "connecting", "qr_ready", "disconnected", "unconfigured"]);
      setGatewayStatus(allowed.has(value.status as GatewayStatus) ? value.status as GatewayStatus : "unavailable");
      if (value.smsAutoPaused) setSmsState("SMS reminders paused");
      else if (value.smsConfigured && value.smsEnabled) setSmsState("SMS ready");
      else if (!value.smsConfigured) setSmsState("SMS not configured");
      else setSmsState("SMS disabled");
    } else {
      setGatewayStatus("unavailable");
      setSmsState("SMS status unavailable");
    }
    if (healthResult.status === "fulfilled") setGatewayHealth(healthResult.value);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!isApiConfigured) return;
    let current = true;
    const isCurrent = () => current;
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh(isCurrent);
    };
    void refresh(isCurrent);
    const timer = window.setInterval(refreshWhenVisible, 60_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refresh, refreshKey]);

  const openIssues = (summary?.remindersFailed ?? 0) + (summary?.remindersUnknown ?? 0) +
    (summary?.messagesFailedThisMonth ?? 0) + (summary?.messagesUnknownThisMonth ?? 0);
  const isConnected = gatewayStatus === "connected";
  const issueDetails = [
    summary?.remindersFailed ? `${summary.remindersFailed} reminder${summary.remindersFailed === 1 ? "" : "s"} failed` : null,
    summary?.remindersUnknown ? `${summary.remindersUnknown} reminder${summary.remindersUnknown === 1 ? "" : "s"} uncertain` : null,
    summary?.messagesFailedThisMonth ? `${summary.messagesFailedThisMonth} message${summary.messagesFailedThisMonth === 1 ? "" : "s"} failed this month` : null,
    summary?.messagesUnknownThisMonth ? `${summary.messagesUnknownThisMonth} message${summary.messagesUnknownThisMonth === 1 ? "" : "s"} uncertain this month` : null,
  ].filter(Boolean).join(" · ");

  if (!isApiConfigured) return null;

  return (
    <motion.section
      aria-labelledby="message-operations-heading"
      className="studio-card overflow-hidden rounded-[var(--radius-panel)]"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border-default px-4 py-4 sm:px-5 lg:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-primary-light text-brand-primary">
            <MessageCircle size={19} />
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wider text-brand-primary">Message operations</p>
            <h2 id="message-operations-heading" className="mt-0.5 text-[18px] font-black leading-tight text-text-primary sm:text-[20px]">Channels and delivery</h2>
            <p className="mt-1 text-[12px] font-medium text-text-secondary">A quick check on what’s connected and what went out.</p>
          </div>
        </div>
        <Button variant="secondary" className="!px-3 text-[12px]" onClick={onOpenSettings}>
          <Settings2 size={15} />
          Channel settings
        </Button>
      </header>

      {loading ? (
        <div role="status" aria-label="Loading message status" className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 lg:p-5">
          {[0, 1, 2, 3].map((item) => <div key={item} className="h-20 animate-pulse rounded-[var(--radius-card)] bg-surface-raised" />)}
        </div>
      ) : (
        <div>
          {(gatewayStatus === "disconnected" || gatewayStatus === "unavailable" || gatewayStatus === "qr_ready") && (
            <div role="alert" className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-[13px] font-semibold text-amber-950 sm:mx-5 lg:mx-6">
              <span>Your gym WhatsApp is {gatewayStatus === "unavailable" ? "unreachable" : "disconnected"}. Open Settings → WhatsApp to check the connection and scan the QR code if needed.{gatewayHealth?.incident_started_at ? ` Issue detected ${new Date(gatewayHealth.incident_started_at).toLocaleString()}.` : ""}</span>
              <Button variant="secondary" className="!px-3 text-[12px]" onClick={onOpenSettings}>Open WhatsApp settings</Button>
            </div>
          )}
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 lg:p-5">
          <div className="rounded-[var(--radius-card)] border border-border-default bg-surface-raised/45 p-3.5">
            <div className="flex items-center gap-2 text-text-secondary">
              {isConnected ? <CheckCircle2 size={15} className="text-status-active" /> : <Activity size={15} className="text-status-due" />}
              <span className="text-[11px] font-bold uppercase tracking-wide">WhatsApp</span>
            </div>
            <p className="mt-2 text-[14px] font-extrabold text-text-primary">{statusText(gatewayStatus)}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-border-default bg-surface-raised/45 p-3.5">
            <div className="flex items-center gap-2 text-text-secondary">
              <MessageCircle size={15} />
              <span className="text-[11px] font-bold uppercase tracking-wide">SMS</span>
            </div>
            <p className="mt-2 text-[14px] font-extrabold text-text-primary">{smsState}</p>
          </div>
          <div className="rounded-[var(--radius-card)] border border-border-default bg-surface-raised/45 p-3.5">
            <div className="flex items-center gap-2 text-text-secondary">
              <Clock3 size={15} />
              <span className="text-[11px] font-bold uppercase tracking-wide">Sent this month</span>
            </div>
            <p className="mt-2 text-[20px] font-black text-text-primary">{summary?.sentThisMonth ?? 0}</p>
            <p className="mt-0.5 text-[11px] font-semibold text-text-muted">Today: {summary?.sentToday ?? 0} · SMS {summary?.smsSentThisMonth ?? 0} · WA {summary?.whatsappSentThisMonth ?? 0}</p>
          </div>
          <div className={`rounded-[var(--radius-card)] border p-3.5 ${openIssues > 0 ? "border-amber-200 bg-amber-50/60" : "border-border-default bg-surface-raised/45"}`}>
            <div className="flex items-center gap-2 text-text-secondary">
              {openIssues > 0 ? <AlertTriangle size={15} className="text-status-due" /> : <CheckCircle2 size={15} className="text-status-active" />}
              <span className="text-[11px] font-bold uppercase tracking-wide">Delivery follow-up</span>
            </div>
            <p className="mt-2 text-[14px] font-extrabold text-text-primary">
              {openIssues > 0 ? `${openIssues} delivery issues` : `${summary?.remindersQueued ?? 0} queued`}
            </p>
            <p className="mt-0.5 text-[11px] font-semibold text-text-muted">
              {issueDetails || "Retries stay in the delivery queue"}
            </p>
          </div>
        </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-default px-4 py-3 sm:px-5 lg:px-6">
        <p className="text-[11px] font-medium text-text-muted">{formatLastSent(summary?.lastSentAt)}</p>
        {error ? (
          <span className="flex items-center gap-2 text-[12px] font-semibold text-status-due" role="alert">
            <span>{error}</span>
            <Button variant="secondary" className="!min-h-8 !px-2.5 !py-1 text-[11px]" onClick={() => { setLoading(true); setRefreshKey((value) => value + 1); }}>
              <RefreshCw size={13} /> Retry
            </Button>
          </span>
        ) : null}
      </div>
    </motion.section>
  );
}
