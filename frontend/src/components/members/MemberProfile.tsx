import { ArrowLeft, Banknote, CalendarCheck, MessageCircle, MessageSquare, Pencil, ReceiptText, RefreshCcw, Scale, TrendingUp, Printer } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { buildAttendanceInsights, buildProgressPoints, summarizeRenewalHistory } from "../../lib/memberInsights";
import { getMemberPendingAmount } from "../../lib/analytics";
import { createWhatsAppLink, formatCurrency, formatDisplayDate, formatPhone, getDisplayMemberStatus, getMemberActionDueDate, getMemberDueKind, todayISO, isPlanLessThanOneMonth } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import { paymentMethodOptions, type AttendanceEntry, type GymClosure, type Member, type MemberNotificationEvent, type PaymentMethod, type PaymentReceipt, type PaymentReceiptInput, type PaymentStatus, type RenewalHistoryEntry, type PlanType } from "../../types";
import { AttendanceTable } from "../attendance/AttendanceTable";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { RenewModal } from "./RenewModal";

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

interface MemberProfileProps {
  member: Member;
  attendance: AttendanceEntry[];
  gymClosures: GymClosure[];
  onBack: () => void;
  onEdit: (memberId: string) => void;
  onSms: (memberId: string) => void;
  onRenew: (memberId: string, start: string, due: string, feesAmount: number, planType: PlanType, paymentStatus: PaymentStatus, partialPaidAmount: number, paymentMethod: PaymentMethod, idempotencyKey: string) => Promise<void>;
  onAddVisit: (memberId: string, visitDate: string, weightKg?: number) => Promise<void>;
  paymentReceipts: PaymentReceipt[];
  renewalHistory: RenewalHistoryEntry[];
  messageHistory: MemberNotificationEvent[];
  messageHistoryLoading: boolean;
  messageHistoryError: string | null;
  onRetryMessageHistory: () => void;
  historyLoading: boolean;
  historyError: string | null;
  onRetryHistory: () => void;
  onAddPaymentReceipt: (memberId: string, input: PaymentReceiptInput) => Promise<void>;
}

export function MemberProfile({ member, attendance, gymClosures, paymentReceipts, renewalHistory, messageHistory, messageHistoryLoading, messageHistoryError, onRetryMessageHistory, historyLoading, historyError, onRetryHistory, onBack, onEdit, onSms, onRenew, onAddVisit, onAddPaymentReceipt }: MemberProfileProps) {
  const [isRenewOpen, setIsRenewOpen] = useState(false);
  const actionDueDate = getMemberActionDueDate(member);
  const actionDueKind = getMemberDueKind(member);
  const openBalance = getMemberPendingAmount(member);
  const displayStatus = getDisplayMemberStatus(member);
  const hasUpcomingRenewal = member.status === "Scheduled" && todayISO() < member.membershipStart && displayStatus === "Active";
  const paymentLabel = member.paymentStatus === "Paid" && openBalance > 0 ? "Plan paid · old balance due" : member.paymentStatus;
  const memberAttendance = useMemo(() => attendance.filter((entry) => entry.memberId === member.id), [attendance, member.id]);
  const memberRenewals = useMemo(() => renewalHistory.filter((entry) => entry.memberId === member.id), [member.id, renewalHistory]);
  const isShortTerm = isPlanLessThanOneMonth(member);

  return (
    <main id="main-content" tabIndex={-1} className="studio-shell relative min-h-screen overflow-hidden">
      <div className="relative mx-auto grid max-w-[1440px] gap-4 px-4 pb-10 pt-4 lg:gap-6 lg:px-8 lg:pt-6">
      <motion.div
        className="flex flex-wrap items-center justify-between gap-3 print:hidden"
        initial={{ opacity: 0, y: -12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
      >
        <Button variant="secondary" onClick={onBack}>
          <ArrowLeft size={18} />
          Back
        </Button>
        <div className="scrollbar-hide flex flex-nowrap gap-2 overflow-x-auto">
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer size={18} />
            <span className="inline">Print / PDF</span>
          </Button>
          {member.status !== "Deleted" && <Button variant="secondary" onClick={() => onEdit(member.id)}>
            <Pencil size={18} />
            <span className="inline">Edit</span>
          </Button>}
          {member.status !== "Deleted" && !isShortTerm && (
            <>
              <Button variant="secondary" onClick={() => onSms(member.id)}>
                <MessageSquare size={18} />
                <span className="inline">SMS</span>
              </Button>
              <a
                className="focus-ring inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-[var(--radius-card)] border border-green-200 bg-green-50 px-3 py-2 text-[15px] font-semibold text-status-active lg:px-4 lg:py-3"
                href={createWhatsAppLink(member)}
                target="_blank"
                rel="noreferrer"
              >
                <MessageCircle size={18} />
                <span className="inline">WhatsApp</span>
              </a>
            </>
          )}
          {member.status !== "Deleted" && <Button onClick={() => setIsRenewOpen(true)}>
            <RefreshCcw size={18} />
            Renew
          </Button>}
        </div>
      </motion.div>

      <motion.section
        className="studio-card overflow-hidden rounded-[var(--radius-card)]"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.1 }}
      >
        <div className="studio-dark grid gap-4 p-4 text-brand-white lg:min-h-56 lg:grid-cols-[1fr_280px] lg:gap-6 lg:p-6">
          <div className="flex items-start gap-4 lg:gap-5">
            <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-full border-2 border-white/20 bg-brand-white/10 flex items-center justify-center shadow-[0_18px_40px_rgba(232,23,93,0.34)] lg:h-20 lg:w-20">
              {member.avatar ? (
                <img src={member.avatar} alt={member.name} className="h-full w-full object-cover rounded-full" />
              ) : (
                <span className="text-[20px] font-black text-brand-white lg:text-[24px]">{member.name.slice(0, 2).toUpperCase()}</span>
              )}
            </div>
            <div>
            <p className="font-mono text-[12px] font-semibold text-brand-primary-light lg:text-[13px]">{member.regNo}</p>
            <h1 className="mt-1 text-[26px] font-extrabold leading-tight lg:mt-2 lg:text-[34px]">{member.name}</h1>
            <div className="mt-3 flex flex-wrap gap-1.5 lg:mt-4 lg:gap-2">
              <Badge tone={displayStatus === "Active" ? "active" : displayStatus === "Expired" ? "expired" : "neutral"}>{displayStatus}</Badge>
              <Badge tone="neutral">{member.goal}</Badge>
              <Badge tone={openBalance > 0 ? "due" : "paid"}>{paymentLabel}</Badge>
            </div>
            </div>
          </div>
          <div className="rounded-[var(--radius-card)] border border-white/10 bg-white/10 p-3 lg:p-4">
            <p className="text-[12px] font-bold uppercase tracking-wider text-white/60">Renewal Date</p>
            <p className="mt-1.5 text-[20px] font-black lg:mt-2 lg:text-[22px]">
              {isShortTerm ? "N/A" : formatDisplayDate(actionDueDate)}
            </p>
            <p className="mt-1 text-[12px] font-bold uppercase tracking-wide text-white/60">
              {hasUpcomingRenewal ? `Next plan starts ${formatDisplayDate(member.membershipStart)}` : paymentLabel}
            </p>
            {hasUpcomingRenewal && member.previousAccessUntil &&
              <p className="mt-1 text-[12px] text-white/80">Check-ins are open through {formatDisplayDate(member.previousAccessUntil)}.</p>}
            {openBalance > 0 ? (
              <div className="mt-2 space-y-1 text-[13px] text-white/80 border-t border-white/10 pt-2 lg:mt-3">
                <div className="flex justify-between">
                  <span>Current plan fee</span>
                  <span className="font-bold">{formatCurrency(member.feesAmount)}</span>
                </div>
                <div className="flex justify-between text-green-300">
                  <span>Paid toward this plan</span>
                  <span className="font-bold">{formatCurrency(member.partialPaidAmount)}</span>
                </div>
                {(member.openingBalanceAmount ?? 0) > 0 && (
                  <div className="flex justify-between">
                    <span>Previous plan balance</span>
                    <span className="font-bold">{formatCurrency(member.openingBalanceAmount ?? 0)}</span>
                  </div>
                )}
                <div className="flex justify-between text-amber-300">
                  <span>Total outstanding</span>
                  <span className="font-bold">{formatCurrency(openBalance)}</span>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-[14px] text-white/70 lg:mt-3 lg:text-[15px]">{formatCurrency(member.feesAmount)}</p>
            )}
          </div>
        </div>

        <div className="grid gap-4 p-4 lg:grid-cols-2 lg:gap-6 lg:p-6">
          <motion.section
            className="grid gap-3 lg:gap-4"
            initial={{ opacity: 0, x: -16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.4, delay: 0.25 }}
          >
            <h2 className="text-[20px] font-black text-text-primary lg:text-[22px]">Member Details</h2>
            <dl className="grid gap-2 lg:gap-3">
              <ProfileRow label="Phone" value={formatPhone(member.phone)} mono />
              <ProfileRow label="Email" value={member.email || "None recorded"} />
              <ProfileRow label="Age" value={`${member.age}`} />
              <ProfileRow label="Gender" value={member.gender} />
              <ProfileRow label="Training Type" value={member.trainingType} />
              <ProfileRow label="Address" value={member.address || "None recorded"} />
              <ProfileRow label="Join Date" value={formatDisplayDate(member.joinDate)} />
              <ProfileRow label="BMI" value={`${member.bmi}`} />
              <ProfileRow label="Weight" value={`${member.weightKg} kg`} />
              <ProfileRow label="Height" value={`${member.heightCm} cm`} />
            </dl>
          </motion.section>

          <motion.section
            className="grid gap-3 lg:gap-4"
            initial={{ opacity: 0, x: 16 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.4, delay: 0.35 }}
          >
            <h2 className="text-[20px] font-black text-text-primary lg:text-[22px]">Training Notes</h2>
            <dl className="grid gap-2 lg:gap-3">
              <ProfileRow label="Health Problem" value={member.healthProblem || "None recorded"} />
              <ProfileRow label="Special Instruction" value={member.specialInstruction || "None recorded"} />
              <ProfileRow label="Warmup" value={member.warmupExercises || "Not recorded"} />
              <ProfileRow label="Flexibility" value={member.flexibilityTraining || "Not recorded"} />
              <ProfileRow label="Cardio" value={member.cardioTraining || "Not recorded"} />
            </dl>
          </motion.section>
        </div>
      </motion.section>

      {historyLoading ? (
        <section role="status" className="studio-card grid gap-3 rounded-[var(--radius-card)] p-4 lg:grid-cols-3 lg:p-5">
          <span className="sr-only">Loading member visit and renewal history</span>
          {[0, 1, 2].map((item) => <div key={item} className="h-24 animate-pulse rounded-xl bg-surface-raised" />)}
        </section>
      ) : historyError ? (
        <section role="alert" className="studio-card flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] p-4">
          <div>
            <h2 className="font-black text-text-primary">Member history didn’t load</h2>
            <p className="mt-1 text-sm text-text-secondary">{historyError}</p>
          </div>
          <Button variant="secondary" onClick={onRetryHistory}>Try again</Button>
        </section>
      ) : (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.45 }}
        >
          <MemberInsightPanel member={member} attendance={memberAttendance} renewalHistory={memberRenewals} />
        </motion.div>
      )}

      {!historyLoading && !historyError ? (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.5 }}
        >
          <PaymentReceiptPanel
            member={member}
            receipts={paymentReceipts}
            onAddPaymentReceipt={onAddPaymentReceipt}
            onRenewClick={() => setIsRenewOpen(true)}
          />
        </motion.div>
      ) : null}

      <MessageHistoryPanel
        history={messageHistory}
        loading={messageHistoryLoading}
        error={messageHistoryError}
        onRetry={onRetryMessageHistory}
      />

      {!historyLoading && !historyError ? (
        <>
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: 0.55 }}
          >
            <RenewalHistoryPanel history={memberRenewals} />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, delay: 0.6 }}
          >
            <AttendanceTable
              memberId={member.id}
              membershipStart={member.membershipStart}
              membershipPeriods={[
                { start: member.membershipStart, end: member.membershipDue },
                ...memberRenewals.map((entry) => ({ start: entry.oldStartDate, end: entry.oldDueDate })),
              ]}
              memberStatus={displayStatus}
              attendance={attendance}
              closures={gymClosures}
              onAddVisit={onAddVisit}
            />
          </motion.div>
        </>
      ) : null}
      </div>

      <RenewModal
        open={isRenewOpen}
        member={member}
        onClose={() => setIsRenewOpen(false)}
        onConfirm={onRenew}
      />
    </main>
  );
}

function MessageHistoryPanel({
  history,
  loading,
  error,
  onRetry,
}: {
  history: MemberNotificationEvent[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const sortedHistory = useMemo(
    () => [...history].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
    [history],
  );

  return (
    <section className="studio-card grid gap-4 rounded-[var(--radius-card)] p-4 lg:grid-cols-[320px_1fr] lg:gap-6 lg:p-6" aria-labelledby="member-message-history-heading">
      <div>
        <p className="flex items-center gap-2 text-[12px] font-black uppercase tracking-wider text-brand-primary">
          <MessageCircle size={16} />
          Communication log
        </p>
        <h2 id="member-message-history-heading" className="mt-1 text-[20px] font-black text-text-primary lg:text-[22px]">Messages to this member</h2>
        <p className="mt-1 text-[13px] font-semibold leading-5 text-text-secondary lg:text-[14px]">
          SMS and WhatsApp delivery attempts appear here. Message text and private provider details are not stored in this log.
        </p>
      </div>

      <div>
        {loading ? (
          <div role="status" className="grid gap-2">
            <span className="sr-only">Loading member message history</span>
            {[0, 1].map((item) => <div key={item} className="h-[76px] animate-pulse rounded-xl bg-surface-raised" />)}
          </div>
        ) : error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-semibold text-text-secondary">Message history couldn’t load. {error}</p>
            <Button variant="secondary" onClick={onRetry}>Try again</Button>
          </div>
        ) : sortedHistory.length ? (
          <ol className="grid gap-2">
            {sortedHistory.map((event) => <MessageHistoryRow key={`${event.source}-${event.id}`} event={event} />)}
          </ol>
        ) : (
          <div className="flex min-h-28 flex-col items-center justify-center rounded-[var(--radius-card)] border border-dashed border-border-default bg-surface-raised px-4 py-5 text-center">
            <span className="grid h-10 w-10 place-items-center rounded-full bg-brand-primary-light text-brand-primary"><MessageSquare size={18} /></span>
            <p className="mt-2 text-sm font-black text-text-primary">No messages sent yet</p>
            <p className="mt-1 max-w-sm text-xs font-semibold text-text-secondary">When you send an SMS or a scheduled reminder runs, its delivery status will show here.</p>
          </div>
        )}
      </div>
    </section>
  );
}

function MessageHistoryRow({ event }: { event: MemberNotificationEvent }) {
  const eventDate = new Date(event.occurredAt);
  const occurredLabel = Number.isNaN(eventDate.getTime())
    ? "Time unavailable"
    : new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(eventDate);
  const statusLabel = event.outcome === "sent" ? "Sent" : event.outcome === "pending" ? "Queued" : event.outcome === "sending" ? "Sending" : event.outcome === "unknown" ? "Needs review" : "Failed";
  const tone = event.outcome === "sent" ? "paid" : event.outcome === "failed" ? "expired" : event.outcome === "unknown" ? "due" : "pending";
  const reminderLabel = event.reminderType === "renewal_3day" ? "3-day renewal reminder" : event.reminderType === "renewal_due" ? "Membership due reminder" : event.reminderType === "balance_overdue" ? "Weekly balance reminder" : "Message";
  const failureHint = event.errorCode === "SMS_NOT_CONFIGURED" ? "SMS provider isn’t connected" : event.errorCode === "WHATSAPP_NOT_CONFIGURED" ? "WhatsApp isn’t connected" : event.outcome === "unknown" ? "Provider didn’t confirm delivery" : event.outcome === "failed" ? "The provider rejected this message" : null;

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-border-default bg-brand-white px-3 py-3 lg:px-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${event.channel === "whatsapp" ? "bg-green-50 text-status-active" : "bg-surface-raised text-text-secondary"}`}>
          {event.channel === "whatsapp" ? <MessageCircle size={18} /> : <MessageSquare size={18} />}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-black text-text-primary">{event.source === "scheduled" ? reminderLabel : `${event.channel === "whatsapp" ? "WhatsApp" : "SMS"} message`}</p>
          <p className="mt-1 text-xs font-semibold text-text-secondary">{event.channel.toUpperCase()} · {occurredLabel}</p>
          {failureHint ? <p className="mt-1 text-xs font-semibold text-status-expired">{failureHint}</p> : null}
        </div>
      </div>
      <Badge tone={tone}>{statusLabel}</Badge>
    </li>
  );
}

function MemberInsightPanel({ member, attendance, renewalHistory }: { member: Member; attendance: AttendanceEntry[]; renewalHistory: RenewalHistoryEntry[] }) {
  const attendanceInsights = useMemo(() => buildAttendanceInsights(attendance), [attendance]);
  const progress = useMemo(() => buildProgressPoints(attendance, member.weightKg), [attendance, member.weightKg]);
  const renewalSummary = useMemo(() => summarizeRenewalHistory(renewalHistory), [renewalHistory]);
  const weightChangeText = progress.weightChangeKg === null ? "No change yet" : `${progress.weightChangeKg > 0 ? "+" : ""}${progress.weightChangeKg} kg`;

  return (
    <section className="studio-card grid gap-3 rounded-[var(--radius-card)] p-4 lg:grid-cols-3 lg:gap-4 lg:p-5">
      <InsightCard
        icon={CalendarCheck}
        label="Attendance Health"
        value={attendanceInsights.statusLabel}
        subtext={attendanceInsights.lastVisitDate ? `Last visit ${formatDisplayDate(attendanceInsights.lastVisitDate)}` : "No check-ins recorded"}
        footer={`${attendanceInsights.visitsThisMonth} visits this month`}
      />
      <InsightCard
        icon={Scale}
        label="Progress"
        value={weightChangeText}
        subtext={progress.latestWeightKg === null ? "Add visit weight to track progress" : `Latest ${progress.latestWeightKg} kg`}
        footer={`${progress.points.length} weight entries`}
      />
      <InsightCard
        icon={TrendingUp}
        label="Renewal History"
        value={`${renewalSummary.count}`}
        subtext={renewalSummary.latestRenewedOn ? `${renewalSummary.latestPlan} · ${formatDisplayDate(renewalSummary.latestRenewedOn)}` : "No renewals yet"}
        footer={`${formatCurrency(renewalSummary.totalAmount)} renewed value`}
      />
    </section>
  );
}

function InsightCard({
  icon: Icon,
  label,
  value,
  subtext,
  footer,
}: {
  icon: typeof CalendarCheck;
  label: string;
  value: string;
  subtext: string;
  footer: string;
}) {
  return (
    <div className="rounded-[var(--radius-card)] border border-border-default bg-brand-white p-3 shadow-sm lg:p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-black uppercase tracking-wider text-text-muted">{label}</p>
          <p className="mt-2 text-[22px] font-black leading-tight text-text-primary">{value}</p>
        </div>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-primary-light text-brand-primary">
          <Icon size={18} />
        </span>
      </div>
      <p className="mt-2 text-[13px] font-bold text-text-secondary">{subtext}</p>
      <p className="mt-3 rounded-full bg-surface-raised px-3 py-1 text-[12px] font-black text-text-primary">{footer}</p>
    </div>
  );
}

function RenewalHistoryPanel({ history }: { history: RenewalHistoryEntry[] }) {
  const sortedHistory = useMemo(
    () => [...history].sort((a, b) => b.renewedOn.localeCompare(a.renewedOn) || b.createdAt.localeCompare(a.createdAt)),
    [history],
  );

  return (
    <section className="studio-card grid gap-4 rounded-[var(--radius-card)] p-4 lg:grid-cols-[320px_1fr] lg:gap-6 lg:p-6">
      <div>
        <p className="flex items-center gap-2 text-[12px] font-black uppercase tracking-wider text-brand-primary">
          <RefreshCcw size={16} />
          Renewal Desk
        </p>
        <h2 className="mt-1 text-[20px] font-black text-text-primary lg:text-[22px]">Renewal history</h2>
        <p className="mt-1 text-[13px] font-semibold leading-5 text-text-secondary lg:text-[14px]">
          Old plan, renewed period, amount, and payment state are kept for reports.
        </p>
      </div>

      <div className="grid gap-2">
        {sortedHistory.length > 0 ? (
          sortedHistory.map((entry) => <RenewalHistoryRow key={entry.id} entry={entry} />)
        ) : (
          <div className="rounded-[var(--radius-card)] border border-dashed border-border-default bg-surface-raised px-3 py-5 text-center text-[13px] font-bold text-text-muted">
            No renewal history saved yet.
          </div>
        )}
      </div>
    </section>
  );
}

function RenewalHistoryRow({ entry }: { entry: RenewalHistoryEntry }) {
  return (
    <div className="grid gap-2 rounded-[var(--radius-card)] border border-border-default bg-brand-white px-3 py-3 sm:grid-cols-[1fr_auto] sm:items-center lg:px-4">
      <div>
        <p className="text-[14px] font-black text-text-primary">
          {entry.oldPlanType} to {entry.newPlanType}
        </p>
        <p className="mt-1 text-[12px] font-bold text-text-secondary">
          {formatDisplayDate(entry.oldDueDate)} renewed to {formatDisplayDate(entry.newDueDate)}
        </p>
        <p className="mt-1 text-[11px] font-black uppercase tracking-wider text-text-muted">Recorded {formatDisplayDate(entry.renewedOn)}</p>
      </div>
      <div className="flex items-center gap-2 sm:justify-end">
        <Badge tone={entry.paymentStatus === "Paid" ? "paid" : entry.paymentStatus === "Partially Paid" ? "due" : "pending"}>{entry.paymentStatus}</Badge>
        <strong className="text-[15px] font-black text-text-primary">{formatCurrency(entry.amount)}</strong>
      </div>
    </div>
  );
}

function PaymentReceiptPanel({
  member,
  receipts,
  onAddPaymentReceipt,
  onRenewClick,
}: {
  member: Member;
  receipts: PaymentReceipt[];
  onAddPaymentReceipt: (memberId: string, input: PaymentReceiptInput) => Promise<void>;
  onRenewClick: () => void;
}) {
  const sortedReceipts = useMemo(
    () =>
      [...receipts].sort((a, b) => {
        const dateCompare = b.paidOn.localeCompare(a.paidOn);
        return dateCompare !== 0 ? dateCompare : b.createdAt.localeCompare(a.createdAt);
      }),
    [receipts],
  );
  const currentCycleReceiptTotal = useMemo(
    () => sortedReceipts
      .filter((receipt) => receipt.membershipStart === member.membershipStart || (!receipt.membershipStart && receipt.paidOn >= member.membershipStart))
      .reduce((sum, receipt) => sum + Math.max(0, receipt.amount - (receipt.openingBalanceAmount ?? 0)), 0),
    [sortedReceipts, member.membershipStart],
  );
  const recordedOpeningAmount = Math.max(0, Math.min(member.partialPaidAmount - currentCycleReceiptTotal, member.feesAmount));
  const balanceAmount = getMemberPendingAmount(member);
  const [paidOn, setPaidOn] = useState(todayISO());
  const [amount, setAmount] = useState(balanceAmount > 0 ? String(balanceAmount) : "");
  const [method, setMethod] = useState<PaymentMethod>("Cash");
  const [note, setNote] = useState("");
  const [receiptNo, setReceiptNo] = useState("");
  const [error, setError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const paymentSubmissionInFlight = useRef(false);
  const paymentIdempotencyKey = useRef<string | null>(null);
  const paymentRequestFingerprint = useRef<string | null>(null);
  const idempotencyMemberId = useRef(member.id);

  useEffect(() => {
    if (idempotencyMemberId.current !== member.id) {
      idempotencyMemberId.current = member.id;
      paymentIdempotencyKey.current = null;
      paymentRequestFingerprint.current = null;
    }
    setPaidOn(todayISO());
    setAmount(balanceAmount > 0 ? String(balanceAmount) : "");
    setMethod("Cash");
    setNote("");
    setReceiptNo("");
    setError("");
  }, [balanceAmount, member.id]);

  const numericAmount = Number(amount);

  async function submitReceipt(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (paymentSubmissionInFlight.current) return;
    setError("");
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError("Enter a valid payment amount.");
      return;
    }
    if (numericAmount > balanceAmount) {
      setError(`Payment can’t exceed the current balance of ${formatCurrency(balanceAmount)}.`);
      return;
    }

    paymentSubmissionInFlight.current = true;
    const requestFingerprint = JSON.stringify({
      memberId: member.id,
      paidOn,
      amount: numericAmount,
      method,
      note: note.trim(),
      receiptNo: receiptNo.trim(),
    });
    if (paymentRequestFingerprint.current !== requestFingerprint) {
      paymentRequestFingerprint.current = requestFingerprint;
      paymentIdempotencyKey.current = crypto.randomUUID();
    }
    const idempotencyKey = paymentIdempotencyKey.current ?? crypto.randomUUID();
    paymentIdempotencyKey.current = idempotencyKey;
    setIsSaving(true);
    try {
      await onAddPaymentReceipt(member.id, {
        paidOn,
        amount: numericAmount,
        method,
        note,
        receiptNo: receiptNo.trim() || undefined,
        idempotencyKey,
      });
      paymentIdempotencyKey.current = null;
      paymentRequestFingerprint.current = null;
      setAmount("");
      setNote("");
      setReceiptNo("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to record payment.");
    } finally {
      paymentSubmissionInFlight.current = false;
      setIsSaving(false);
    }
  }

  function handlePrintReceipt(receipt: { receiptNo: string; paidOn: string; amount: number; method: string }) {
    const receiptHtml = `<!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Receipt_${escapeHtml(receipt.receiptNo)}</title>
          <style>
            @page { size: 80mm auto; margin: 0; }
            body {
              font-family: system-ui, -apple-system, sans-serif;
              width: 74mm;
              margin: 0 auto;
              padding: 15px 5px;
              color: #1f2937;
              background: #ffffff;
              font-size: 11px;
              line-height: 1.5;
            }
            .text-center { text-align: center; }
            .header h1 {
              margin: 0;
              font-size: 18px;
              font-weight: 800;
              letter-spacing: 0.05em;
              color: #db2777;
            }
            .header p {
              margin: 2px 0;
              font-size: 9px;
              text-transform: uppercase;
              letter-spacing: 0.08em;
              color: #6b7280;
              font-weight: 600;
            }
            .header .address {
              margin-top: 1px;
              font-size: 9px;
              color: #9ca3af;
              text-transform: none;
              letter-spacing: normal;
              font-weight: normal;
            }
            .divider {
              border-top: 1px dashed #e5e7eb;
              margin: 12px 0;
            }
            .title {
              font-weight: 800;
              font-size: 12px;
              margin: 6px 0;
              color: #374151;
              letter-spacing: 0.05em;
            }
            table {
              width: 100%;
              border-collapse: collapse;
              margin: 10px 0;
            }
            td {
              padding: 5px 0;
              vertical-align: middle;
            }
            .label {
              color: #4b5563;
              font-weight: 500;
              text-align: left;
              width: 40%;
            }
            .value {
              text-align: right;
              font-weight: 600;
              color: #111827;
            }
            .amount-box {
              background: #fdf2f8;
              border: 1px solid #fbcfe8;
              border-radius: 8px;
              padding: 12px;
              text-align: center;
              font-size: 15px;
              font-weight: 800;
              color: #db2777;
              margin: 15px 0;
              letter-spacing: 0.02em;
            }
            .footer {
              font-size: 9px;
              color: #9ca3af;
              margin-top: 15px;
              line-height: 1.4;
            }
          </style>
        </head>
        <body>
          <div class="header text-center">
            <h1>FITNESS WORLD</h1>
            <p>Unisex Gym & Fitness Center</p>
            <p class="address">M.G.R Nagar, Chennai</p>
          </div>
          <div class="divider"></div>
          <div class="title text-center">PAYMENT RECEIPT</div>
          <table>
            <tr>
              <td class="label">Receipt No</td>
              <td class="value">${escapeHtml(receipt.receiptNo)}</td>
            </tr>
            <tr>
              <td class="label">Date</td>
              <td class="value">${escapeHtml(formatDisplayDate(receipt.paidOn))}</td>
            </tr>
            <tr>
              <td class="label">Member ID</td>
              <td class="value">${escapeHtml(member.regNo)}</td>
            </tr>
            <tr>
              <td class="label">Name</td>
              <td class="value">${escapeHtml(member.name)}</td>
            </tr>
            <tr>
              <td class="label">Method</td>
              <td class="value">${escapeHtml(receipt.method)}</td>
            </tr>
          </table>
          <div class="divider"></div>
          <div class="amount-box">
            PAID: ₹${receipt.amount}
          </div>
          <div class="divider"></div>
          <div class="footer text-center">
            <p style="margin: 0; font-weight: 600; color: #6b7280;">Thank you for training with us!</p>
            <p style="margin: 2px 0 0 0;">Please keep this receipt for your reference.</p>
          </div>
          <script>
            window.onload = function() {
              window.print();
              window.close();
            }
          </script>
        </body>
      </html>`;

    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      useAppStore.getState().pushToast({
        title: "Pop-up blocked",
        message: "Allow pop-ups for GymOS to print or save this receipt.",
        tone: "error",
      });
      return;
    }
    printWindow.document.write(receiptHtml);
    printWindow.document.close();
  }

  return (
    <section className="studio-card grid gap-4 rounded-[var(--radius-card)] p-4 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-6 lg:p-6">
      <div className="grid gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="flex items-center gap-2 text-[12px] font-black uppercase tracking-wider text-brand-primary">
              <ReceiptText size={16} />
              Payment Desk
            </p>
            <h2 className="mt-1 text-[20px] font-black text-text-primary lg:text-[22px]">Receipt history</h2>
            <p className="mt-1 text-[13px] font-semibold leading-5 text-text-secondary lg:text-[14px]">
              Track every collection without changing plan dates or training details.
            </p>
          </div>
          <Badge tone={balanceAmount > 0 ? "due" : "paid"}>
            {member.paymentStatus === "Paid" && balanceAmount > 0 ? "Plan paid · old balance due" : member.paymentStatus}
          </Badge>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <PaymentMetric label="Plan Fees" value={formatCurrency(member.feesAmount)} />
          <PaymentMetric label="Current plan paid" value={formatCurrency(member.partialPaidAmount)} tone="green" />
          {member.openingBalanceAmount > 0 ? <PaymentMetric label="Prior plan balance" value={formatCurrency(member.openingBalanceAmount)} tone="amber" /> : null}
          <PaymentMetric label="Total open balance" value={formatCurrency(balanceAmount)} tone={balanceAmount > 0 ? "amber" : "green"} />
        </div>

        {member.status === "Deleted" ? (
          <div className="rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-4 text-sm font-semibold text-text-secondary">
            This member record is archived. Their payment ledger stays available below for reference.
          </div>
        ) : balanceAmount === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-emerald-200 bg-emerald-50 p-4 print:hidden">
            <div>
              <p className="font-bold text-emerald-900">You’re all caught up</p>
              <p className="mt-1 text-sm font-medium text-emerald-800">Start the next fee cycle when you renew this member’s plan.</p>
            </div>
            <Button type="button" onClick={onRenewClick}>
              <RefreshCcw size={17} />
              Renew plan
            </Button>
          </div>
        ) : (
        <form className="grid gap-3 rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-3 lg:p-4 print:hidden" onSubmit={submitReceipt}>
          <p className="rounded-[var(--radius-card)] border border-amber-200 bg-amber-50/60 px-3 py-2 text-[12px] font-medium leading-5 text-amber-900">
            Record a payment after you confirm it outside GymOS. Cash, UPI, and bank transfers are entered manually; this app does not verify them with a payment provider.
          </p>
          <div className="flex items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-[13px] font-black uppercase tracking-wider text-text-primary">
              <Banknote size={16} className="text-brand-primary" />
              Record Payment
            </p>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-amber-50 px-3 py-1 text-[12px] font-black text-amber-700">Due {formatCurrency(balanceAmount)}</span>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Amount" type="number" step="1" min="1" value={amount} onChange={(event) => setAmount(event.target.value)} disabled={isSaving} />
            <Input label="Paid Date" type="date" max={todayISO()} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} disabled={isSaving} />
            <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
              Method
              <select className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3" value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)} disabled={isSaving}>
                {paymentMethodOptions.map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            </label>
            <Input label="Receipt No" placeholder="Auto if empty" value={receiptNo} onChange={(event) => setReceiptNo(event.target.value)} disabled={isSaving} />
          </div>
          <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
            Note
            <textarea
              className="studio-input min-h-20 w-full px-3 py-2.5 text-[14px] font-normal lg:px-4 lg:py-3 lg:text-[15px]"
              value={note}
              maxLength={180}
              onChange={(event) => setNote(event.target.value)}
              disabled={isSaving}
              placeholder="Cash counter, UPI reference, or trainer note"
            />
          </label>
          {error ? <p className="rounded-[var(--radius-card)] bg-red-50 px-3 py-2 text-[12px] font-bold text-status-expired">{error}</p> : null}
          <Button type="submit" disabled={isSaving}>
            <ReceiptText size={18} />
            {isSaving ? "Saving…" : "Save receipt"}
          </Button>
        </form>
        )}
      </div>

      <div className="rounded-[var(--radius-card)] border border-border-default bg-brand-white p-3 lg:p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[12px] font-black uppercase tracking-wider text-text-muted">Ledger</p>
          <span className="rounded-full bg-surface-raised px-3 py-1 text-[12px] font-black text-text-secondary">
            {sortedReceipts.length + (recordedOpeningAmount > 0 ? 1 : 0)} entries
          </span>
        </div>
        <div className="mt-3 grid gap-2">
          {recordedOpeningAmount > 0 ? (
            <ReceiptRow
              title="Recorded before receipt log"
              date={formatDisplayDate(member.membershipStart)}
              amount={recordedOpeningAmount}
              method="Opening"
              note="Existing paid amount kept from the member record"
            />
          ) : null}
          {sortedReceipts.length > 0 ? (
            sortedReceipts.map((receipt) => (
              <ReceiptRow
                key={receipt.id}
                title={receipt.receiptNo}
                date={formatDisplayDate(receipt.paidOn)}
                amount={receipt.amount}
                method={receipt.method}
                note={[
                  receipt.openingBalanceAmount ? `${formatCurrency(receipt.openingBalanceAmount)} applied to prior plan balance` : "",
                  receipt.note || "",
                ].filter(Boolean).join(" · ") || "No note"}
                onPrint={() => handlePrintReceipt(receipt)}
                deliveryLabel={getReceiptDeliveryLabel(receipt)}
              />
            ))
          ) : recordedOpeningAmount <= 0 ? (
            <div className="rounded-[var(--radius-card)] border border-dashed border-border-default bg-surface-raised px-3 py-5 text-center text-[13px] font-bold text-text-muted">
              No receipts saved yet.
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function PaymentMetric({ label, value, tone = "neutral" }: { label: string; value: string; tone?: "neutral" | "green" | "amber" }) {
  const toneClass = tone === "green" ? "text-status-active" : tone === "amber" ? "text-status-due" : "text-text-primary";
  return (
    <div className="rounded-[var(--radius-card)] border border-border-default bg-brand-white px-3 py-2.5 lg:px-4 lg:py-3">
      <p className="text-[11px] font-black uppercase tracking-wider text-text-muted">{label}</p>
      <p className={`mt-1 text-[20px] font-black ${toneClass}`}>{value}</p>
    </div>
  );
}

function ReceiptRow({
  title,
  date,
  amount,
  method,
  note,
  onPrint,
  deliveryLabel,
}: {
  title: string;
  date: string;
  amount: number;
  method: string;
  note: string;
  onPrint?: () => void;
  deliveryLabel?: string;
}) {
  return (
    <div className="grid gap-2 rounded-[var(--radius-card)] border border-border-default bg-surface-raised px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-mono text-[12px] font-black text-text-primary">{title}</p>
          <p className="mt-0.5 text-[12px] font-bold text-text-muted">{date} · {method}</p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <strong className="text-[15px] text-status-active">{formatCurrency(amount)}</strong>
          {onPrint && (
            <button
              type="button"
              className="focus-ring flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 bg-brand-white text-slate-600 hover:text-brand-primary hover:border-brand-primary/40 transition print:hidden"
              onClick={onPrint}
              title="Print/Download receipt slip"
            >
              <Printer size={12} />
            </button>
          )}
        </div>
      </div>
      <p className="line-clamp-2 text-[12px] font-semibold leading-5 text-text-secondary">{note}</p>
      {deliveryLabel && <p className="text-[12px] font-semibold text-text-secondary">{deliveryLabel}</p>}
    </div>
  );
}

function getReceiptDeliveryLabel(receipt: PaymentReceipt): string {
  const labels: string[] = [];
  if (receipt.deliveryStatus) {
    labels.push(formatReceiptChannelStatus("WhatsApp", receipt.deliveryStatus, receipt.deliveryError));
  }
  for (const delivery of receipt.deliveryChannels ?? []) {
    labels.push(formatReceiptChannelStatus(delivery.channel === "email" ? "Email" : "SMS", delivery.status, delivery.error));
  }
  return labels.length ? labels.join(" · ") : "Receipt saved. Use Print to save a PDF.";
}

function formatReceiptChannelStatus(channel: string, status: NonNullable<PaymentReceipt["deliveryStatus"]>, error?: string): string {
  switch (status) {
    case "pending": return `${channel} receipt queued`;
    case "sending": return `Sending receipt by ${channel}`;
    case "sent": return `${channel} provider accepted the receipt`;
    case "failed": return `${channel} send failed. Print the receipt or review settings.`;
    case "unknown": return `${channel} delivery needs review before retrying`;
    case "skipped": return error === "RECEIPT_SHARED_CONTACT"
      ? `Shared ${channel.toLowerCase()} contact. Confirm the recipient before sharing.`
      : `${channel} skipped because contact details or consent changed.`;
  }
}

function ProfileRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="grid min-w-0 grid-cols-[92px_minmax(0,1fr)] gap-2 rounded-lg bg-surface-raised px-3 py-2.5 sm:grid-cols-[120px_minmax(0,1fr)] lg:grid-cols-[148px_minmax(0,1fr)] lg:gap-3 lg:px-4 lg:py-3">
      <dt className="text-[14px] font-semibold text-text-muted lg:text-[15px]">{label}</dt>
      <dd className={mono ? "min-w-0 break-words font-mono text-[12px] text-text-primary lg:text-[13px]" : "min-w-0 break-words text-[14px] font-semibold text-text-primary lg:text-[15px]"}>{value}</dd>
    </div>
  );
}
