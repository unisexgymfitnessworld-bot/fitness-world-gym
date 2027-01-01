import { AlertTriangle, CheckCircle2, Clock3, Eye, MessageCircle, RefreshCw } from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, isApiConfigured } from "../../lib/api";
import { formatDisplayDate } from "../../lib/utils";
import type { Member, ReminderDeliveryIssue } from "../../types";
import { Button } from "../ui/Button";

interface ReminderDeliveryQueueProps {
  members: Member[];
  onView: (memberId: string) => void;
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function issueCopy(issue: ReminderDeliveryIssue): { title: string; detail: string } {
  if (issue.status === "unknown") {
    return {
      title: "Delivery needs a quick check",
      detail: "We couldn’t confirm whether this message went through. Check with the member before sending it again.",
    };
  }
  return {
    title: "Message needs a follow-up",
    detail: "The provider rejected this message. Check the member’s phone number and channel setup, then contact them manually if needed.",
  };
}

export function ReminderDeliveryQueue({ members, onView }: ReminderDeliveryQueueProps) {
  const [issues, setIssues] = useState<ReminderDeliveryIssue[]>([]);
  const [loading, setLoading] = useState(isApiConfigured);
  const [error, setError] = useState<string | null>(null);
  const [reviewedNotice, setReviewedNotice] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const reviewedIds = useRef(new Set<string>());

  const refresh = useCallback(async (isCurrent: () => boolean) => {
    if (!isApiConfigured) return;
    try {
      const nextIssues = await api.reminderDeliveryIssues();
      if (!isCurrent()) return;
      setIssues(nextIssues.filter((issue) => !reviewedIds.current.has(issue.id)));
      setError(null);
    } catch {
      if (!isCurrent()) return;
      setError("We couldn’t check message delivery right now.");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  async function markReviewed(issue: ReminderDeliveryIssue): Promise<void> {
    if (reviewingId) return;
    setReviewingId(issue.id);
    setError(null);
    try {
      await api.reviewReminderDeliveryIssue(issue.id);
      reviewedIds.current.add(issue.id);
      setIssues((current) => current.filter((candidate) => candidate.id !== issue.id));
      setReviewedNotice(true);
    } catch {
      setError("We couldn’t update this delivery yet. Please try again.");
    } finally {
      setReviewingId(null);
    }
  }

  useEffect(() => {
    if (!isApiConfigured) return;
    let current = true;
    const isCurrent = () => current;
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh(isCurrent);
    };
    void refresh(isCurrent);
    const timer = window.setInterval(refreshWhenVisible, 30_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refresh, refreshKey]);

  if (!isApiConfigured || (!loading && !error && issues.length === 0 && !reviewedNotice)) return null;

  return (
    <motion.section
      aria-labelledby="reminder-delivery-heading"
      className="studio-card overflow-hidden rounded-[var(--radius-panel)]"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border-default px-4 py-4 sm:px-5 lg:px-6">
        <div>
          <div className="flex items-center gap-2 text-status-expired">
            <MessageCircle size={16} />
            <p className="text-[11px] font-bold uppercase tracking-wider">Message delivery</p>
          </div>
          <h2 id="reminder-delivery-heading" className="mt-1 text-[19px] font-black leading-tight text-text-primary sm:text-[21px]">
            Reminder updates
          </h2>
          <p className="mt-1 text-[13px] font-medium text-text-secondary">We’ll let you know when a message needs your attention.</p>
        </div>
        {issues.length > 0 ? (
          <span role="status" aria-live="polite" className="rounded-full bg-red-50 px-3 py-1 text-[12px] font-bold text-status-expired">
            {issues.length} {issues.length === 1 ? "update" : "updates"}
          </span>
        ) : null}
      </header>

      {loading ? (
        <div aria-label="Loading message delivery updates" className="grid gap-3 p-4 sm:p-5" role="status">
          {[0, 1].map((item) => <div key={item} className="h-24 animate-pulse rounded-[var(--radius-card)] bg-surface-raised" />)}
        </div>
      ) : error ? (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
          <p role="alert" className="text-[13px] font-semibold text-text-secondary">{error}</p>
          <Button variant="secondary" onClick={() => { setLoading(true); setRefreshKey((value) => value + 1); }}>
            <RefreshCw size={15} />
            Try again
          </Button>
        </div>
      ) : issues.length === 0 && reviewedNotice ? (
        <div className="flex items-center gap-3 p-4 text-status-active sm:p-5" role="status" aria-live="polite">
          <CheckCircle2 size={20} />
          <p className="text-[13px] font-semibold">You’re all caught up. The delivery history is still saved.</p>
        </div>
      ) : (
        <div className="grid gap-3 p-4 sm:p-5 lg:p-6">
          {issues.map((issue, index) => {
            const member = members.find((candidate) => candidate.id === issue.memberId);
            const copy = issueCopy(issue);
            return (
              <motion.article
                key={issue.id}
                className="flex min-w-0 flex-col gap-3 rounded-[var(--radius-card)] border border-amber-200 bg-amber-50/45 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, delay: Math.min(index * 0.025, 0.15) }}
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand-white text-amber-700 shadow-sm">
                    {issue.status === "unknown" ? <AlertTriangle size={17} /> : <Clock3 size={17} />}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-bold text-text-primary">{member?.name ?? "Member"} · {issue.channel === "sms" ? "SMS" : "WhatsApp"}</p>
                    <p className="mt-1 text-[13px] font-bold text-text-primary">{copy.title}</p>
                    <p className="mt-0.5 max-w-3xl text-[12px] font-medium leading-5 text-text-secondary">{copy.detail}</p>
                    <p className="mt-1 text-[11px] font-semibold text-text-muted">
                      {issue.reminderType === "renewal_3day" ? "3-day reminder" : issue.reminderType === "balance_overdue" ? "Weekly balance reminder" : "Expiry-day reminder"} · {formatDisplayDate(issue.scheduledFor)}
                      {formatUpdatedAt(issue.updatedAt) ? ` · Updated ${formatUpdatedAt(issue.updatedAt)}` : ""}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:w-auto sm:shrink-0">
                  {member ? (
                    <Button variant="secondary" className="!px-2.5 text-[12px] sm:text-[13px]" onClick={() => onView(member.id)} aria-label={`Review ${member.name}`}>
                      <Eye size={15} />
                      Member
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    className="!px-2.5 text-[12px] sm:text-[13px]"
                    onClick={() => void markReviewed(issue)}
                    disabled={reviewingId !== null}
                    aria-label={`Mark ${member?.name ?? "member"} ${issue.channel} delivery as reviewed`}
                  >
                    <CheckCircle2 size={15} />
                    {reviewingId === issue.id ? "Saving…" : "Mark reviewed"}
                  </Button>
                </div>
              </motion.article>
            );
          })}
        </div>
      )}
    </motion.section>
  );
}
