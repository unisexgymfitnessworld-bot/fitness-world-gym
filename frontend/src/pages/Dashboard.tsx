import { BarChart3, CalendarClock, ChevronDown, ClipboardList, FileSpreadsheet, FileUp, IndianRupee, MessageSquare, RefreshCw, Settings2, TrendingUp, UsersRound, UserCheck, type LucideIcon } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { FilterBar } from "../components/filters/FilterBar";
import { FollowUpQueue } from "../components/followups/FollowUpQueue";
import { DashboardVisuals } from "../components/dashboard/DashboardVisuals";
import { MemberActivityTrend } from "../components/dashboard/MemberActivityTrend";
import { TrainerWhatsAppFollowups } from "../components/followups/TrainerWhatsAppFollowups";
import { MessageOperationsCard } from "../components/followups/MessageOperationsCard";
import { PaymentClaimsQueue } from "../components/followups/PaymentClaimsQueue";
import { ReminderDeliveryQueue } from "../components/followups/ReminderDeliveryQueue";
import { Toast } from "../components/layout/Toast";
import { TopBar } from "../components/layout/TopBar";
import { GymMenuDrawer, useWhatsAppConnection, WhatsAppIndicator } from "../components/layout/GymMenuDrawer";
import { MemberProfile } from "../components/members/MemberProfile";
import { MemberSheet } from "../components/members/MemberSheet";
import { MemberTable } from "../components/members/MemberTable";
import { SmsModal } from "../components/sms/SmsModal";
import { ConfirmModal } from "../components/ui/ConfirmModal";
import { SettingsModal } from "../components/layout/SettingsModal";
import { ReportExportModal } from "../components/layout/ReportExportModal";
import { useAuth } from "../hooks/useAuth";
import { useMembers } from "../hooks/useMembers";
import { getMemberActivitySummary, getMemberPendingAmount, getPaymentSummaryWindows, getReceiptMemberIdsForAnalyticsRange, summarizeAnalyticsRange, summarizeMemberAnalytics, type AnalyticsRange } from "../lib/analytics";
import { api, isApiConfigured } from "../lib/api";
import { haptic } from "../lib/feedback";
import { buildTodayFollowUps } from "../lib/followUps";
import type { MessageTemplateId } from "../lib/messageTemplates";
import { daysUntil, formatCurrency, formatDisplayDate, getDisplayMemberStatus, getMemberActionDueDate, getMemberDueKind, isPlanLessThanOneMonth } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import type { GymClosure, MemberInput, MemberNotificationEvent, PaymentReceiptInput, PaymentReceiptSummary, PaymentStatus, PlanType } from "../types";

export function Dashboard() {
  const { signOut } = useAuth();
  const { members, attendance, paymentReceipts, renewalHistory, stats, loading, loadError, loadFailed, lastSyncedAt, retryLoad, loadMemberHistory, loadMemberReceipts, upsertMember, upsertMembers, suspendMember, deleteMember, renewMember, addVisit, addPaymentReceipt } = useMembers();
  const trainer = useAppStore((state) => state.trainer);
  const filters = useAppStore((state) => state.filters);
  const selectedMemberId = useAppStore((state) => state.selectedMemberId);
  const editingMemberId = useAppStore((state) => state.editingMemberId);
  const smsMemberId = useAppStore((state) => state.smsMemberId);
  const toast = useAppStore((state) => state.toast);
  const setFilter = useAppStore((state) => state.setFilter);
  const setSelectedMemberId = useAppStore((state) => state.setSelectedMemberId);
  const setEditingMemberId = useAppStore((state) => state.setEditingMemberId);
  const setSmsMemberId = useAppStore((state) => state.setSmsMemberId);
  const pushToast = useAppStore((state) => state.pushToast);
  const [confirmingSuspendId, setConfirmingSuspendId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const whatsappConnection = useWhatsAppConnection();
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"profile" | "whatsapp" | "status">("profile");
  const openSettings = (tab: "profile" | "whatsapp" | "status" = "profile") => { setSettingsTab(tab); setIsSettingsOpen(true); };
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [reportSection, setReportSection] = useState<"reports" | "import">("reports");
  const [deskPage, setDeskPage] = useState(() => window.location.hash.slice(1) || "overview");
  useEffect(() => {
    const changePage = () => { setDeskPage(window.location.hash.slice(1) || "overview"); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", changePage);
    return () => window.removeEventListener("hashchange", changePage);
  }, []);
  const [reportAttendance, setReportAttendance] = useState<typeof attendance>([]);
  const [reportPaymentReceipts, setReportPaymentReceipts] = useState<typeof paymentReceipts>([]);
  const [reportRenewalHistory, setReportRenewalHistory] = useState<typeof renewalHistory>([]);
  const [reportHistoryLoading, setReportHistoryLoading] = useState(false);
  const [reportHistoryError, setReportHistoryError] = useState<string | null>(null);
  const reportLoadRequestId = useRef(0);
  const [paymentReceiptSummary, setPaymentReceiptSummary] = useState<PaymentReceiptSummary | null>(null);
  const [gymClosures, setGymClosures] = useState<GymClosure[]>([]);
  const [paymentSummaryLoading, setPaymentSummaryLoading] = useState(isApiConfigured);
  const [paymentSummaryError, setPaymentSummaryError] = useState<string | null>(null);
  const [paymentSummaryRefresh, setPaymentSummaryRefresh] = useState(0);
  const paymentSummaryHasValue = useRef(false);
  const [memberHistoryLoading, setMemberHistoryLoading] = useState(false);
  const [memberHistoryError, setMemberHistoryError] = useState<string | null>(null);
  const [memberHistoryAttempt, setMemberHistoryAttempt] = useState(0);
  const [memberMessageHistory, setMemberMessageHistory] = useState<MemberNotificationEvent[]>([]);
  const [memberMessageHistoryLoading, setMemberMessageHistoryLoading] = useState(false);
  const [memberMessageHistoryError, setMemberMessageHistoryError] = useState<string | null>(null);
  const [memberMessageHistoryAttempt, setMemberMessageHistoryAttempt] = useState(0);
  const [analysisRange, setAnalysisRange] = useState<AnalyticsRange>("2m");
  const [smsTemplateId, setSmsTemplateId] = useState<MessageTemplateId | undefined>(undefined);
  const [activeMetricFilter, setActiveMetricFilter] = useState<string | null>(null);

  useEffect(() => {
    if (!isApiConfigured || loading || loadFailed) return;
    const url = new URL(window.location.href);
    const memberId = url.searchParams.get("paymentMember");
    if (!memberId) return;
    url.searchParams.delete("paymentMember");
    window.history.replaceState(window.history.state, "", url);
    const candidate = members.find((member) => member.id === memberId && member.status !== "Deleted");
    if (candidate) setSelectedMemberId(candidate.id);
    else pushToast({ title: "Member unavailable", message: "This member isn’t available in your gym workspace.", tone: "error" });
  }, [loading, loadFailed, members, setSelectedMemberId, pushToast]);

  useEffect(() => {
    if (!isApiConfigured) return;
    let current = true;
    const refreshClosures = () => {
      if (document.visibilityState !== "visible") return;
      void api.gymClosures().then((closures) => {
        if (current) setGymClosures(closures);
      }).catch((error: unknown) => {
        console.warn("Gym closure schedule could not be loaded", error);
      });
    };
    refreshClosures();
    const timer = window.setInterval(refreshClosures, 30_000);
    document.addEventListener("visibilitychange", refreshClosures);
    return () => {
      current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshClosures);
    };
  }, []);

  const dashboardSummary = useMemo(() => {
    const summary = summarizeMemberAnalytics(members, isApiConfigured ? [] : paymentReceipts, new Date(), renewalHistory);
    if (!isApiConfigured || !paymentReceiptSummary) return summary;
    return {
      ...summary,
      thisMonth: {
        ...summary.thisMonth,
        memberCount: paymentReceiptSummary.currentMonthActivityMemberCount,
        newMembers: paymentReceiptSummary.currentMonthNewMemberCount,
        renewals: paymentReceiptSummary.currentMonthRenewalCount,
        collectedAmount: paymentReceiptSummary.thisMonthCollectedAmount,
      },
      allTime: { ...summary.allTime, collectedAmount: paymentReceiptSummary.allTimeCollectedAmount },
    };
  }, [members, paymentReceiptSummary, paymentReceipts, renewalHistory]);
  const analysisActivity = useMemo(() => {
    if (isApiConfigured && paymentReceiptSummary) {
      return {
        memberCount: paymentReceiptSummary.activityMemberCount,
        newMembers: paymentReceiptSummary.rangeNewMemberCount,
        renewals: paymentReceiptSummary.rangeRenewalCount,
        memberIds: paymentReceiptSummary.activityMemberIds,
      };
    }
    return getMemberActivitySummary(members, renewalHistory, analysisRange);
  }, [analysisRange, members, paymentReceiptSummary, renewalHistory]);
  const analysisMemberIds = useMemo(() => new Set(analysisActivity.memberIds), [analysisActivity.memberIds]);
  const analysisMembers = useMemo(() => members.filter((member) => analysisMemberIds.has(member.id)), [analysisMemberIds, members]);
  const receiptMemberIds = useMemo(
    () => isApiConfigured
      ? new Set(paymentSummaryLoading || paymentSummaryError ? [] : paymentReceiptSummary?.rangeMemberIds ?? [])
      : getReceiptMemberIdsForAnalyticsRange(paymentReceipts, analysisRange),
    [paymentReceiptSummary, paymentReceipts, paymentSummaryLoading, paymentSummaryError, analysisRange],
  );
  const selectedAnalysis = useMemo(() => {
    const summary = summarizeAnalyticsRange(members, analysisRange, isApiConfigured ? [] : paymentReceipts, new Date(), renewalHistory);
    const withActivity = {
      ...summary,
      memberCount: analysisActivity.memberCount,
      newMembers: analysisActivity.newMembers,
      renewals: analysisActivity.renewals,
    };
    return isApiConfigured && paymentReceiptSummary
      ? { ...withActivity, collectedAmount: paymentReceiptSummary.rangeCollectedAmount }
      : withActivity;
  }, [analysisActivity, analysisRange, members, paymentReceiptSummary, paymentReceipts, renewalHistory]);
  const todayFollowUps = useMemo(() => buildTodayFollowUps(members, attendance), [attendance, members]);
  const planInsight = useMemo(() => {
    const counts = new Map<string, number>();
    analysisMembers.forEach((member) => counts.set(member.planType, (counts.get(member.planType) ?? 0) + 1));
    const [planType = "No plans", count = 0] = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0] ?? [];
    return { planType, count };
  }, [analysisMembers]);

  const baseFilteredMembers = useMemo(() => {
    return members.filter((member) => {
      const displayStatus = getDisplayMemberStatus(member);
      const statusMatch = filters.status === "All" ? displayStatus !== "Deleted" : displayStatus === filters.status;
      const goalMatch = filters.goal === "All Goals" || member.goal === filters.goal;
      const paymentMatch = filters.payment === "All Payments" ||
        (filters.payment === "Open Balance" ? getMemberPendingAmount(member) > 0 :
          member.paymentStatus === filters.payment && (filters.payment !== "Paid" || getMemberPendingAmount(member) === 0));
      const dueMatch =
        !filters.dueSoon ||
        (displayStatus === "Active" &&
          !isPlanLessThanOneMonth(member) &&
          daysUntil(getMemberActionDueDate(member)) >= 0 &&
          daysUntil(getMemberActionDueDate(member)) <= 3);
      const monthMatch = filters.month === "All" ||
        (member.membershipStart && member.membershipStart.startsWith(filters.month)) ||
        (member.joinDate && member.joinDate.startsWith(filters.month));
      const trainingTypeMatch =
        !filters.trainingType ||
        filters.trainingType === "All Training" ||
        member.trainingType === filters.trainingType;
      const planTypeMatch =
        !filters.planType ||
        filters.planType === "All Plans" ||
        member.planType === filters.planType;

      let metricMatch = true;
      if (activeMetricFilter === "members_added") {
        metricMatch = analysisMemberIds.has(member.id);
      } else if (activeMetricFilter === "money_collected") {
        metricMatch = receiptMemberIds.has(member.id);
      } else if (activeMetricFilter === "pending_fees") {
        metricMatch = analysisMemberIds.has(member.id) && getMemberPendingAmount(member) > 0;
      } else if (activeMetricFilter === "active_now") {
        metricMatch = analysisMemberIds.has(member.id) && displayStatus === "Active";
      } else if (activeMetricFilter === "most_used_plan") {
        metricMatch = analysisMemberIds.has(member.id) && member.planType === planInsight.planType;
      } else if (activeMetricFilter === "next_renewal") {
        metricMatch = analysisMemberIds.has(member.id) && displayStatus === "Active" && !isPlanLessThanOneMonth(member) && daysUntil(getMemberActionDueDate(member)) >= 0 && daysUntil(getMemberActionDueDate(member)) <= 7;
      }

      return statusMatch && goalMatch && paymentMatch && dueMatch && monthMatch && trainingTypeMatch && planTypeMatch && metricMatch;
    });
  }, [filters.dueSoon, filters.goal, filters.payment, filters.status, filters.month, filters.trainingType, filters.planType, members, activeMetricFilter, analysisMemberIds, receiptMemberIds, planInsight.planType]);

  const monthlyStats = useMemo(() => {
    if (filters.month === "All") return null;
    const monthReceipts = paymentReceipts.filter((receipt) => receipt.paidOn.startsWith(filters.month));
    const collected = monthReceipts.reduce((sum, receipt) => sum + receipt.amount, 0);
    const pendingMembers = members.filter((member) => member.status !== "Deleted" && getMemberPendingAmount(member) > 0);
    const pending = pendingMembers.reduce((sum, member) => sum + getMemberPendingAmount(member), 0);

    const [year, monthStr] = filters.month.split("-");
    const dateObj = new Date(Number(year), Number(monthStr) - 1, 1);
    const monthLabel = dateObj.toLocaleDateString("en-US", { month: "long", year: "numeric" });

    return {
      monthLabel,
      collected: isApiConfigured ? paymentReceiptSummary?.monthCollectedAmount ?? 0 : collected,
      pending,
      receiptCount: isApiConfigured ? paymentReceiptSummary?.monthReceiptCount ?? 0 : monthReceipts.length,
      memberCount: isApiConfigured ? paymentReceiptSummary?.monthMemberCount ?? 0 : new Set(monthReceipts.map((receipt) => receipt.memberId)).size,
      pendingMembers: pendingMembers.length,
    };
  }, [members, paymentReceiptSummary, paymentReceipts, filters.month]);

  const confirmingMember = members.find((member) => member.id === confirmingSuspendId) ?? null;
  const confirmingDeleteMember = members.find((member) => member.id === confirmingDeleteId) ?? null;

  const selectedMember = members.find((member) => member.id === selectedMemberId) ?? null;
  const editingMember = members.find((member) => member.id === editingMemberId) ?? null;
  const smsMember = members.find((member) => member.id === smsMemberId) ?? null;
  const selectedMemberPaymentReceipts = useMemo(
    () => (selectedMember ? paymentReceipts.filter((receipt) => receipt.memberId === selectedMember.id) : []),
    [paymentReceipts, selectedMember],
  );
  const selectedMemberRenewalHistory = useMemo(
    () => (selectedMember ? renewalHistory.filter((entry) => entry.memberId === selectedMember.id) : []),
    [renewalHistory, selectedMember],
  );

  useEffect(() => {
    if (!isApiConfigured) {
      setPaymentSummaryLoading(false);
      setPaymentSummaryError(null);
      return;
    }
    let current = true;
    if (!paymentSummaryHasValue.current) setPaymentSummaryLoading(true);
    setPaymentSummaryError(null);
    const windows = getPaymentSummaryWindows(analysisRange, filters.month);
    void api.paymentReceiptSummary(windows).then((summary) => {
      if (!current) return;
      setPaymentReceiptSummary(summary);
      paymentSummaryHasValue.current = true;
      setPaymentSummaryLoading(false);
    }).catch((error: unknown) => {
      if (!current) return;
      setPaymentSummaryError(error instanceof Error ? error.message : "Payment totals could not be loaded.");
      setPaymentSummaryLoading(false);
    });
    return () => {
      current = false;
    };
  }, [analysisRange, filters.month, paymentSummaryRefresh]);

  useEffect(() => {
    if (!isApiConfigured) return;
    const refresh = () => {
      if (document.visibilityState === "visible") setPaymentSummaryRefresh((attempt) => attempt + 1);
    };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  function handleRetryDashboardData(): void {
    if (loadError) retryLoad();
    setPaymentSummaryRefresh((attempt) => attempt + 1);
  }

  function handleCloseSettings(): void {
    setIsSettingsOpen(false);
    if (isApiConfigured) {
      void api.gymClosures().then(setGymClosures).catch((error: unknown) => {
        console.warn("Gym closure schedule could not be refreshed", error);
      });
    }
  }

  async function loadReportHistory(): Promise<void> {
    const requestId = ++reportLoadRequestId.current;
    setReportHistoryError(null);
    if (!isApiConfigured) {
      setReportAttendance(attendance);
      setReportPaymentReceipts(paymentReceipts);
      setReportRenewalHistory(renewalHistory);
      setReportHistoryLoading(false);
      return;
    }

    setReportHistoryLoading(true);
    const [attendanceResult, receiptsResult, renewalResult] = await Promise.allSettled([
      api.allAttendance(),
      api.allPaymentReceipts(),
      api.allRenewalHistory(),
    ]);
    if (requestId !== reportLoadRequestId.current) return;
    setReportHistoryLoading(false);
    if (attendanceResult.status === "fulfilled" && receiptsResult.status === "fulfilled" && renewalResult.status === "fulfilled") {
      setReportAttendance(attendanceResult.value);
      setReportPaymentReceipts(receiptsResult.value);
      setReportRenewalHistory(renewalResult.value);
      return;
    }
    setReportHistoryError("Complete report history couldn’t be loaded. Check your connection and try again.");
  }

  function handleOpenReports(section: "reports" | "import" = "reports"): void {
    setReportSection(section);
    setIsExportOpen(true);
    if (section === "reports") void loadReportHistory();
  }

  function handleRetryReportHistory(): void {
    void loadReportHistory();
  }

  function handleCloseReports(): void {
    setIsExportOpen(false);
    reportLoadRequestId.current += 1;
    setReportHistoryLoading(false);
    setReportHistoryError(null);
    if (isApiConfigured) {
      setReportAttendance([]);
      setReportPaymentReceipts([]);
      setReportRenewalHistory([]);
    }
  }

  function handleRetryMemberHistory(): void {
    setMemberHistoryError(null);
    setMemberHistoryLoading(true);
    setMemberHistoryAttempt((attempt) => attempt + 1);
  }

  function handleRetryMemberMessageHistory(): void {
    setMemberMessageHistoryError(null);
    setMemberMessageHistoryLoading(true);
    setMemberMessageHistoryAttempt((attempt) => attempt + 1);
  }

  useEffect(() => {
    if (!selectedMember) {
      setMemberHistoryLoading(false);
      setMemberHistoryError(null);
      return;
    }
    let current = true;
    setMemberHistoryLoading(true);
    setMemberHistoryError(null);
    void Promise.all([loadMemberHistory(selectedMember.id), loadMemberReceipts(selectedMember.id, true)]).then(() => {
      if (current) setMemberHistoryLoading(false);
    }).catch((error: unknown) => {
      if (!current) return;
      setMemberHistoryLoading(false);
      setMemberHistoryError(error instanceof Error ? error.message : "Please check your connection and try again.");
    });
    return () => {
      current = false;
    };
  }, [selectedMember?.id, loadMemberHistory, loadMemberReceipts, memberHistoryAttempt]);

  useEffect(() => {
    if (!isApiConfigured || !selectedMember) return;
    const memberId = selectedMember.id;
    const refreshReceipts = () => {
      if (document.visibilityState === "visible") void loadMemberReceipts(memberId, true).catch(() => {});
    };
    const timer = window.setInterval(refreshReceipts, 30_000);
    document.addEventListener("visibilitychange", refreshReceipts);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshReceipts);
    };
  }, [selectedMember?.id, loadMemberReceipts]);

  useEffect(() => {
    if (!selectedMember) {
      setMemberMessageHistory([]);
      setMemberMessageHistoryLoading(false);
      setMemberMessageHistoryError(null);
      return;
    }
    if (!isApiConfigured) {
      setMemberMessageHistory([]);
      setMemberMessageHistoryLoading(false);
      return;
    }
    let current = true;
    setMemberMessageHistoryLoading(true);
    setMemberMessageHistoryError(null);
    void api.memberNotificationHistory(selectedMember.id).then((events) => {
      if (current) setMemberMessageHistory(events);
    }).catch((error: unknown) => {
      if (!current) return;
      setMemberMessageHistoryError(error instanceof Error ? error.message : "Message history could not be loaded.");
    }).finally(() => {
      if (current) setMemberMessageHistoryLoading(false);
    });
    return () => { current = false; };
  }, [selectedMember?.id, memberMessageHistoryAttempt]);

  useEffect(() => {
    if (selectedMemberId) {
      window.scrollTo(0, 0);
    }
  }, [selectedMemberId]);

  const urgentMembers = useMemo(() => {
    return members
      .filter((member) =>
        member.status === "Active" &&
        !isPlanLessThanOneMonth(member) &&
        daysUntil(getMemberActionDueDate(member)) >= 0 &&
        daysUntil(getMemberActionDueDate(member)) <= 7
      )
      .sort((a, b) => daysUntil(getMemberActionDueDate(a)) - daysUntil(getMemberActionDueDate(b)))
      .slice(0, 3);
  }, [members]);
  const nextDueMember = urgentMembers[0] ?? null;

  const pendingTotal = useMemo(() => {
    return dashboardSummary.allTime.pendingAmount;
  }, [dashboardSummary.allTime.pendingAmount]);
  const nextDueDate = nextDueMember ? getMemberActionDueDate(nextDueMember) : null;
  const nextDueKind = nextDueMember ? getMemberDueKind(nextDueMember) : null;

  function refreshPaymentSummary(): void {
    if (isApiConfigured) setPaymentSummaryRefresh((attempt) => attempt + 1);
  }

  function openSms(memberId: string, template?: MessageTemplateId): void {
    setSmsTemplateId(template);
    setSmsMemberId(memberId);
  }

  function closeSms(): void {
    setSmsMemberId(null);
    setSmsTemplateId(undefined);
  }

  async function saveMember(input: MemberInput | MemberInput[], memberId?: string, signupId?: string): Promise<void> {
    try {
      if (Array.isArray(input)) {
        const savedMembers = await upsertMembers(input, signupId);
        refreshPaymentSummary();
        haptic("success");
        pushToast({
          title: "Couple members added",
          message: savedMembers.map((saved) => saved.name).join(" + "),
          tone: "success",
        });
        return;
      }

      const saved = await upsertMember(input, memberId, signupId);
      if (!memberId) refreshPaymentSummary();
      haptic("success");
      pushToast({
        title: memberId ? "Member updated" : "Member added",
        message: `${saved.regNo} ${saved.name}`,
        tone: "success",
      });
    } catch (error) {
      pushToast({
        title: "Save failed",
        message: error instanceof Error ? error.message : "Unable to save member details",
        tone: "error",
      });
      throw error;
    }
  }

  async function handleSuspend(memberId: string): Promise<void> {
    const member = members.find((m) => m.id === memberId);
    const wasSuspended = member?.status === "Suspended";
    try {
      await suspendMember(memberId);
      pushToast({
        title: wasSuspended ? "Member restored" : "Member suspended",
        message: wasSuspended ? "Member status was restored based on due date." : "Status changed successfully.",
        tone: "info",
      });
    } catch (error) {
      pushToast({
        title: wasSuspended ? "Unsuspend failed" : "Suspend failed",
        message: error instanceof Error ? error.message : "Unable to change status",
        tone: "error",
      });
    }
  }

  const tableRef = useRef<HTMLDivElement>(null);

  function handleMetricClick(metric: string): void {
    if (deskPage !== "gym-members") window.location.hash = "gym-members";
    setActiveMetricFilter((current) => {
      const next = current === metric ? null : metric;
      if (next) {
        setTimeout(() => {
          tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 80);
      }
      return next;
    });
  }

  async function handleMessageSend(memberId: string, message: string, type: "sms" | "whatsapp"): Promise<void> {
    try {
      if (!isApiConfigured) {
        throw new Error("Preview mode doesn’t send messages. Connect the gym API to use SMS or WhatsApp.");
      }
      const result = type === "whatsapp"
        ? await api.sendWhatsApp(memberId, message)
        : await api.sendSms(memberId, message);
      const failed = result.results?.filter((entry) => entry.status !== "sent") ?? [];
      const sentCount = result.results?.filter((entry) => entry.status === "sent").length ?? 1;
      if (sentCount === 0) throw new Error("Nothing was sent. Check the channel status and try again.");
      if (failed.length > 0) {
        pushToast({
          title: "Partly sent",
          message: `${sentCount} channel sent; ${failed.length} needs a follow-up. Check message delivery before retrying.`,
          tone: "info",
        });
        return;
      }
      pushToast({
        title: type === "whatsapp" ? "WhatsApp sent" : "SMS sent",
        message: message.slice(0, 52),
        tone: "success",
      });
    } catch (error) {
      pushToast({
        title: type === "whatsapp" ? "WhatsApp failed" : "SMS failed",
        message: error instanceof Error ? error.message : `${type === "whatsapp" ? "WhatsApp" : "SMS"} could not be sent`,
        tone: "error",
      });
      throw error;
    }
  }

  async function handleRenew(memberId: string, start: string, due: string, feesAmount: number, planType?: PlanType, paymentStatus?: PaymentStatus, partialPaidAmount?: number, paymentMethod?: "Cash" | "UPI" | "Card" | "Bank Transfer" | "Other", idempotencyKey?: string): Promise<void> {
    try {
      await renewMember(memberId, start, due, feesAmount, planType, paymentStatus, partialPaidAmount, paymentMethod, idempotencyKey);
      refreshPaymentSummary();
      haptic("success");
      pushToast({
        title: "Membership renewed",
        message: `Plan start: ${formatDisplayDate(start)}`,
        tone: "success",
      });
    } catch (error) {
      pushToast({
        title: "Renewal failed",
        message: error instanceof Error ? error.message : "Unable to renew membership",
        tone: "error",
      });
      throw error;
    }
  }

  async function handleAddVisit(memberId: string, visitDate: string, weightKg?: number): Promise<void> {
    try {
      await addVisit(memberId, visitDate, weightKg);
      haptic("success");
      pushToast({
        title: "Visit logged",
        message: `Date: ${formatDisplayDate(visitDate)}`,
        tone: "success",
      });
    } catch (error) {
      pushToast({
        title: "Log visit failed",
        message: error instanceof Error ? error.message : "Unable to log visit",
        tone: "error",
      });
      throw error;
    }
  }

  async function handleAddPaymentReceipt(memberId: string, input: PaymentReceiptInput): Promise<void> {
    try {
      const receipt = await addPaymentReceipt(memberId, input);
      refreshPaymentSummary();
      haptic("success");
      pushToast({
        title: "Payment receipt saved",
        message: `${receipt.receiptNo} · ${formatCurrency(receipt.amount)}`,
        tone: "success",
      });
    } catch (error) {
      pushToast({
        title: "Payment save failed",
        message: error instanceof Error ? error.message : "Unable to record payment",
        tone: "error",
      });
      throw error;
    }
  }

  if (!trainer) {
    return null;
  }

  if (isApiConfigured && loadFailed) {
    return (
      <div className="min-h-screen bg-surface-raised">
        <TopBar trainer={trainer} onLogout={() => void signOut()} onSettings={() => setIsSettingsOpen(true)} onReports={handleOpenReports} onAddMember={() => setEditingMemberId("new")} />
        <main id="main-content" tabIndex={-1} className="grid min-h-[calc(100vh-5rem)] place-items-center px-5 py-10">
          <section className="max-w-md text-center">
            <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-brand-primary-light text-brand-primary">
              <UsersRound size={34} strokeWidth={1.8} />
            </div>
            <h1 className="mt-6 text-2xl font-black text-text-primary">Your member list didn’t come through</h1>
            <p className="mt-2 text-base leading-7 text-text-secondary">{loadError ?? "Your gym records are still safe. Check your connection and try loading them again."}</p>
            <button
              type="button"
              onClick={retryLoad}
              disabled={loading}
              className="focus-ring mt-6 inline-flex min-h-12 items-center gap-2 rounded-[var(--radius-card)] bg-brand-primary px-5 font-bold text-white transition active:scale-[0.98] disabled:cursor-wait disabled:opacity-70"
            >
              <RefreshCw size={17} className={loading ? "animate-spin" : undefined} />
              {loading ? "Loading your gym data…" : "Try again"}
            </button>
          </section>
        </main>
        <ReportExportModal
          open={isExportOpen}
          initialSection={reportSection}
          members={members}
          attendance={reportAttendance}
          paymentReceipts={reportPaymentReceipts}
          renewalHistory={reportRenewalHistory}
          loadingData={reportHistoryLoading}
          dataError={loadError ?? reportHistoryError ?? "Member records aren’t available yet."}
          onRetryData={retryLoad}
          onClose={handleCloseReports}
        />
      </div>
    );
  }

  if (selectedMember) {
    return (
      <>
        <TopBar trainer={trainer} onLogout={() => void signOut()} onSettings={() => setIsSettingsOpen(true)} onReports={handleOpenReports} onAddMember={() => setEditingMemberId("new")} members={members} onSelectMember={setSelectedMemberId} />
        {!isApiConfigured ? <PreviewModeNotice /> : null}
        {(loadError || paymentSummaryError) && <DataLoadNotice message={loadError ?? paymentSummaryError!} onRetry={handleRetryDashboardData} />}
        <MemberProfile
          member={selectedMember}
          attendance={attendance}
          gymClosures={gymClosures}
          paymentReceipts={selectedMemberPaymentReceipts}
          renewalHistory={selectedMemberRenewalHistory}
          messageHistory={memberMessageHistory}
          messageHistoryLoading={memberMessageHistoryLoading}
          messageHistoryError={memberMessageHistoryError}
          onRetryMessageHistory={handleRetryMemberMessageHistory}
          historyLoading={memberHistoryLoading}
          historyError={memberHistoryError}
          onRetryHistory={handleRetryMemberHistory}
          onBack={() => setSelectedMemberId(null)}
          onEdit={setEditingMemberId}
          onSms={(memberId) => openSms(memberId)}
          onRenew={(memberId, start, due, feesAmount, planType, paymentStatus, partialPaidAmount, paymentMethod, idempotencyKey) => handleRenew(memberId, start, due, feesAmount, planType, paymentStatus, partialPaidAmount, paymentMethod, idempotencyKey)}
          onAddVisit={handleAddVisit}
          onAddPaymentReceipt={(memberId, input) => handleAddPaymentReceipt(memberId, input)}
        />
        <MemberSheet open={editingMemberId !== null} member={editingMember} onClose={() => setEditingMemberId(null)} onSave={saveMember} />
        <SmsModal member={smsMember} open={smsMember !== null} initialTemplate={smsTemplateId} onClose={closeSms} onSend={handleMessageSend} />
        <SettingsModal open={isSettingsOpen} trainer={trainer} onClose={handleCloseSettings} />
        <ReportExportModal
          open={isExportOpen}
          initialSection={reportSection}
          members={members}
          attendance={reportAttendance}
          paymentReceipts={reportPaymentReceipts}
          renewalHistory={reportRenewalHistory}
          loadingData={reportHistoryLoading}
          dataError={reportHistoryError}
          onRetryData={handleRetryReportHistory}
          onImportMember={(input, requestId) => upsertMember(input, undefined, requestId)}
          onImportPayment={handleAddPaymentReceipt}
          onClose={handleCloseReports}
        />
        <Toast toast={toast} />
      </>
    );
  }

  return (
    <>
      <div className="gym-app-shell">
        <aside className="gym-sidebar" aria-label="Gym sections">
          <div className="gym-sidebar-brand"><span className="gym-sidebar-mark"><img src="/brand/fitness-world-logo-tight.png" alt="" /></span><span><strong>FITNESS WORLD</strong><small>TRAINER DESK</small></span></div>
          <nav className="gym-sidebar-nav" aria-label="Dashboard sections">
            <a className={deskPage === "overview" ? "gym-sidebar-active" : ""} href="#overview"><BarChart3 size={17} /> Overview</a>
            <a className={deskPage === "gym-members" ? "gym-sidebar-active" : ""} href="#gym-members"><UsersRound size={17} /> Members</a>
            <a className={deskPage === "gym-followups" ? "gym-sidebar-active" : ""} href="#gym-followups"><ClipboardList size={17} /> Follow-ups</a>
            <a className={deskPage === "gym-insights" ? "gym-sidebar-active" : ""} href="#gym-insights"><TrendingUp size={17} /> Performance</a>
            <a className={deskPage === "gym-messaging" ? "gym-sidebar-active" : ""} href="#gym-messaging"><MessageSquare size={17} /> Messaging</a>
          </nav>
          <div className="gym-sidebar-group">Connections</div>
          <button type="button" className="gym-sidebar-settings gym-sidebar-connection" onClick={() => openSettings("whatsapp")}><MessageSquare size={17} className="text-green-700" /> WhatsApp <WhatsAppIndicator status={whatsappConnection} /></button>
          <button type="button" className="gym-sidebar-settings gym-sidebar-connection" onClick={() => openSettings("status")}><Settings2 size={17} /> SMS &amp; status</button>
          <button type="button" className="gym-sidebar-settings" onClick={() => openSettings()}><Settings2 size={17} /> Settings</button>
          <div className="gym-sidebar-art" aria-hidden="true"><img src="/brand/trainer-real.png" alt="" /></div>
        </aside>
        <div className="gym-app-content">
      <GymMenuDrawer open={menuOpen} onClose={() => setMenuOpen(false)} page={deskPage} whatsapp={whatsappConnection} onSettings={(tab) => { setMenuOpen(false); openSettings(tab); }} />
      <TopBar hideSettingsButton onOpenMenu={() => setMenuOpen(true)} trainer={trainer} onLogout={() => void signOut()} onSettings={() => openSettings()} onReports={handleOpenReports} onAddMember={() => setEditingMemberId("new")} members={members} onSelectMember={setSelectedMemberId} />
      {!isApiConfigured ? <PreviewModeNotice /> : null}
      {(loadError || paymentSummaryError) && <DataLoadNotice message={loadError ?? paymentSummaryError!} onRetry={handleRetryDashboardData} />}
      <main id="main-content" tabIndex={-1} className="studio-shell gym-dashboard relative min-h-screen overflow-hidden">
        <div className="relative mx-auto grid max-w-[1500px] gap-3 px-3 pb-24 pt-3 sm:px-4 lg:gap-4 lg:px-6 lg:pt-5">
          {(deskPage === "overview" || !["gym-members", "gym-followups", "gym-messaging", "gym-insights"].includes(deskPage)) && <><motion.section
            className="studio-card dashboard-hero order-1 overflow-hidden rounded-[var(--radius-panel)]"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            <div className="p-3 sm:p-4">
              <div className="gym-hero-banner flex flex-wrap items-end justify-between gap-3 rounded-[var(--radius-card)] p-4 sm:p-5">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/90">Fitness World · Daily overview</p>
                  <h1 className="mt-1 max-w-[500px] text-[24px] font-black leading-tight text-white sm:text-[30px]">Gym performance</h1>
                </div>
                <p className="text-[12px] font-semibold text-white/90">{stats.total} members · {stats.active} active</p>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
                <CommandMetric icon={UserCheck} label="Active members" value={`${stats.active}`} tone="green" subtext={`${stats.total} registered members`} index={0} />
                <CommandMetric icon={IndianRupee} label="Payment follow-ups" value={`${dashboardSummary.allTime.pendingMembers}`} tone="pink" subtext={`${formatCurrency(pendingTotal)} open balance`} index={1} />
                <CommandMetric icon={CalendarClock} label="Renew soon" value={`${stats.dueThisWeek}`} tone="amber" subtext="Next 7 days" index={2} />
                <CommandMetric icon={TrendingUp} label="Received this month" value={formatCurrency(dashboardSummary.thisMonth.collectedAmount)} tone="green" subtext={paymentSummaryLoading ? "Updating receipts…" : "Logged payments"} index={3} />
              </div>
              <div className="gym-overview-tools" aria-label="Member data tools">
                <span>Member data</span>
                {isApiConfigured && <button type="button" disabled={loading} onClick={() => { retryLoad(); refreshPaymentSummary(); }}><RefreshCw size={15} className={loading ? "animate-spin" : ""} /> {loading ? "Refreshing data…" : "Refresh data"}</button>}
                <button type="button" onClick={() => handleOpenReports("import")}><FileUp size={15} /> Import member sheet</button>
                <button type="button" onClick={() => handleOpenReports("reports")}><FileSpreadsheet size={15} /> Reports &amp; export</button>
              </div>
              {isApiConfigured && lastSyncedAt && !loadError && <p role="status" className="mt-2 text-xs text-text-secondary">Members and recent visits synced at {lastSyncedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.</p>}
            </div>
          </motion.section>

          <div className="order-2"><DashboardVisuals members={members} attendance={attendance} collectedThisMonth={dashboardSummary.thisMonth.collectedAmount} /></div>
          </>}

          {deskPage === "gym-insights" && <motion.section
            id="gym-insights"
            className="studio-card order-6 overflow-hidden rounded-[var(--radius-panel)]"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, delay: 0.04 }}
          >
            <details className="group" open>
              <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-4 py-4 focus-ring sm:px-5 lg:px-6">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-brand-primary">More insights</p>
                  <h2 className="mt-1 text-[18px] font-black leading-tight text-text-primary sm:text-[20px]">Gym performance</h2>
                  <p className="mt-1 text-[13px] font-medium text-text-secondary">Optional trends and reporting filters.</p>
                </div>
                <span className="inline-flex items-center gap-2 rounded-lg border border-border-default bg-surface-raised px-3 py-2 text-[13px] font-semibold text-text-secondary">
                  <span className="group-open:hidden">Show insights</span>
                  <span className="hidden group-open:inline">Hide insights</span>
                  <ChevronDown size={16} className="transition-transform duration-150 group-open:rotate-180" />
                </span>
              </summary>
              <div className="border-t border-border-default">
                <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-4 sm:px-5 lg:px-6">
                  <p className="text-[13px] font-medium text-text-secondary">Choose a range to review activity, collections, balances, and plans.</p>
                  <label className="grid gap-1 text-[11px] font-bold text-text-secondary" htmlFor="analysis-range">
                Reporting period
                <select
                  id="analysis-range"
                  aria-label="Analysis range"
                  value={analysisRange}
                  onChange={(event) => setAnalysisRange(event.target.value as AnalyticsRange)}
                  className="studio-select min-h-11 min-w-36 rounded-[var(--radius-card)] bg-brand-white px-3 text-[14px] font-semibold"
                >
                  <option value="1m">1 Month</option>
                  <option value="2m">2 Months</option>
                  <option value="all">All Time</option>
                </select>
                  </label>
                </div>
                <div className="px-3 pb-1 sm:px-4">
                  <MemberActivityTrend members={members} attendance={attendance} />
                </div>
                <div className="grid gap-2 p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-3">
              <InsightMetric
                label="Member Activity"
                value={`${selectedAnalysis.memberCount}`}
                subtext={`${selectedAnalysis.newMembers} new · ${selectedAnalysis.renewals} renewals`}
                footer={selectedAnalysis.label}
                tone="pink"
                onClick={() => handleMetricClick("members_added")}
                active={activeMetricFilter === "members_added"}
              />
              <InsightMetric
                label="Money Collected"
                value={paymentSummaryLoading ? "…" : formatCurrency(selectedAnalysis.collectedAmount)}
                subtext="Receipt ledger total for this range"
                footer={selectedAnalysis.label}
                tone="green"
                onClick={() => handleMetricClick("money_collected")}
                active={activeMetricFilter === "money_collected"}
              />
              <InsightMetric
                label="Pending Fees"
                value={formatCurrency(selectedAnalysis.pendingAmount)}
                subtext={`${selectedAnalysis.pendingMembers} payment follow-ups`}
                footer="Need collection"
                tone="amber"
                onClick={() => handleMetricClick("pending_fees")}
                active={activeMetricFilter === "pending_fees"}
              />
              <InsightMetric
                label="Active Now"
                value={`${selectedAnalysis.activeCount}`}
                subtext={`${selectedAnalysis.coupleMembers} couple records`}
                footer="Running plans"
                tone="green"
                onClick={() => handleMetricClick("active_now")}
                active={activeMetricFilter === "active_now"}
              />
              <InsightMetric
                label="Most Used Plan"
                value={planInsight.planType}
                subtext={`${planInsight.count} members using this plan`}
                footer="Plan demand"
                tone="sky"
                onClick={() => handleMetricClick("most_used_plan")}
                active={activeMetricFilter === "most_used_plan"}
              />
              <InsightMetric
                label="Next Renewal"
                value={nextDueDate ? `${daysUntil(nextDueDate)}d` : "Clear"}
                subtext={nextDueMember ? nextDueMember.name : "No renewals this week"}
                footer={nextDueDate ? `${nextDueKind}: ${formatDisplayDate(nextDueDate)}` : "No follow-up"}
                tone="amber"
                onClick={() => handleMetricClick("next_renewal")}
                active={activeMetricFilter === "next_renewal"}
              />
                </div>
              </div>
            </details>
          </motion.section>}

          {deskPage === "gym-followups" && <section id="gym-followups" className="order-5">
          <FollowUpQueue
            items={todayFollowUps}
            onView={setSelectedMemberId}
            onMessage={(memberId, template) => openSms(memberId, template)}
            onOpenMembers={() => {
              setActiveMetricFilter(null);
              document.getElementById("member-register")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          />
          </section>}

          {deskPage === "gym-messaging" && <section id="gym-messaging" className="order-[7]">
          <>
          {isApiConfigured && <TrainerWhatsAppFollowups />}

          {isApiConfigured && <PaymentClaimsQueue
            members={members}
            onResolved={() => {
              retryLoad();
              setPaymentSummaryRefresh((value) => value + 1);
            }}
          />}

          <MessageOperationsCard onOpenSettings={() => setIsSettingsOpen(true)} />

          <ReminderDeliveryQueue members={members} onView={setSelectedMemberId} />
          </>
          </section>}

          {deskPage === "gym-members" && <div className="order-3"><FilterBar filters={filters} resultCount={baseFilteredMembers.length} onChange={setFilter} members={members} /></div>}
          
          {monthlyStats && (
            <motion.section
              className="studio-card order-6 overflow-hidden rounded-[var(--radius-panel)] p-4 lg:p-6"
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.4 }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-default pb-3 lg:pb-4">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-brand-primary">Receipt Summary</p>
                  <h3 className="text-[18px] font-black text-text-primary sm:text-[20px]">
                    Payments recorded: <span className="text-text-secondary">{monthlyStats.monthLabel}</span>
                  </h3>
                </div>
                <div className="rounded-full bg-brand-primary-light px-3 py-1 text-[13px] font-bold text-brand-primary shadow-sm">
                  {paymentSummaryLoading ? "Updating receipt totals…" : `${monthlyStats.receiptCount} receipts · ${monthlyStats.memberCount} members`}
                </div>
              </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:gap-4">
                <div className="rounded-[var(--radius-card)] border border-slate-100 bg-brand-white p-3 lg:p-4 shadow-sm flex flex-col justify-between">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">Collected by receipt date</span>
                    <p className="mt-1 text-[20px] font-black text-text-primary lg:text-[24px]">
                      {paymentSummaryLoading ? "…" : formatCurrency(monthlyStats.collected)}
                    </p>
                  </div>
                  <p className="mt-2 text-[11px] font-semibold text-text-secondary">Total of saved payment receipts</p>
                </div>

                <div className="rounded-[var(--radius-card)] border border-emerald-100 bg-emerald-50/20 p-3 lg:p-4 shadow-sm flex flex-col justify-between">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">Receipt entries</span>
                    <p className="mt-1 text-[20px] font-black text-status-active lg:text-[24px]">{paymentSummaryLoading ? "…" : monthlyStats.receiptCount}</p>
                  </div>
                  <p className="mt-2 text-[11px] font-semibold text-emerald-700">{monthlyStats.memberCount} members made a payment</p>
                </div>

                <div className="rounded-[var(--radius-card)] border border-amber-100 bg-amber-50/20 p-3 lg:p-4 shadow-sm flex flex-col justify-between">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800">Open balances · all members</span>
                    <p className="mt-1 text-[20px] font-black text-status-due lg:text-[24px]">
                      {formatCurrency(monthlyStats.pending)}
                    </p>
                  </div>
                  <p className="mt-2 text-[11px] font-semibold text-amber-700">Across {monthlyStats.pendingMembers} members</p>
                </div>
              </div>
            </motion.section>
          )}

          {activeMetricFilter && (
            <div ref={tableRef} className="order-4 flex items-center justify-between rounded-xl border border-brand-primary/20 bg-brand-primary-light/35 px-4 py-3 scroll-mt-4">
              <div className="flex items-center gap-2">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-brand-primary opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-brand-primary"></span>
                </span>
                <span className="text-[14px] font-bold text-brand-primary">
                  Dashboard Filter Active: <span className="underline">{
                    activeMetricFilter === "members_added" ? "Member Activity" :
                    activeMetricFilter === "money_collected" ? "Money Collected" :
                    activeMetricFilter === "pending_fees" ? "Pending Fees Dues" :
                    activeMetricFilter === "active_now" ? "Active Members" :
                    activeMetricFilter === "most_used_plan" ? `Most Used Plan (${planInsight.planType})` :
                    "Next Renewal Alerts"
                  }</span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveMetricFilter(null)}
                className="text-[12px] font-black uppercase tracking-wider text-brand-primary hover:text-brand-primary-dark transition bg-brand-white px-2.5 py-1 rounded-md border border-brand-primary/10 shadow-sm cursor-pointer"
              >
                Clear Snapshot Filter
              </button>
            </div>
          )}

          {deskPage === "gym-members" && <div className="order-4"><MemberTable
            members={baseFilteredMembers}
            query={filters.query}
            loading={loading}
            onView={setSelectedMemberId}
            onEdit={setEditingMemberId}
            onSms={(memberId) => openSms(memberId)}
            onSuspend={setConfirmingSuspendId}
            onDelete={setConfirmingDeleteId}
            isDbEmpty={members.length === 0}
            onAddClick={() => setEditingMemberId("new")}
            onClearFilters={() => {
              setActiveMetricFilter(null);
              setFilter("query", "");
              setFilter("status", "All");
              setFilter("goal", "All Goals");
              setFilter("payment", "All Payments");
              setFilter("month", "All");
              setFilter("dueSoon", false);
              setFilter("trainingType", "All Training");
              setFilter("planType", "All Plans");
            }}
          /></div>}
        </div>
      </main>
        </div>
      </div>
      <MemberSheet open={editingMemberId !== null} member={editingMemberId === "new" ? null : editingMember} onClose={() => setEditingMemberId(null)} onSave={saveMember} />
      <SmsModal member={smsMember} open={smsMember !== null} initialTemplate={smsTemplateId} onClose={closeSms} onSend={handleMessageSend} />
      <ConfirmModal
        open={confirmingSuspendId !== null}
        title={confirmingMember?.status === "Suspended" ? "Unsuspend Member" : "Suspend Member"}
        message={
          confirmingMember?.status === "Suspended"
            ? `Are you sure you want to unsuspend ${confirmingMember?.name ?? "this member"}? Their plan status will be restored based on due date.`
            : `Are you sure you want to suspend ${confirmingMember?.name ?? "this member"}? Their active plan status will be updated to Suspended.`
        }
        confirmText={confirmingMember?.status === "Suspended" ? "Unsuspend" : "Suspend"}
        variant={confirmingMember?.status === "Suspended" ? "success" : "danger"}
        onConfirm={async () => {
          if (confirmingSuspendId) {
            await handleSuspend(confirmingSuspendId);
            setConfirmingSuspendId(null);
          }
        }}
        onClose={() => setConfirmingSuspendId(null)}
      />
      <ConfirmModal
        open={confirmingDeleteId !== null}
        title="Delete Member"
        message={`Are you sure you want to delete ${confirmingDeleteMember?.name ?? "this member"}? This will soft-delete the member and keep their history in the system. They can be viewed by selecting the "Deleted" status filter.`}
        confirmText="Delete"
        variant="danger"
        onConfirm={async () => {
          if (confirmingDeleteId) {
            try {
              await deleteMember(confirmingDeleteId);
              refreshPaymentSummary();
              pushToast({
                title: "Member Deleted",
                message: `${confirmingDeleteMember?.name ?? "Member"} has been soft-deleted successfully.`,
                tone: "success",
              });
            } catch (error) {
              pushToast({
                title: "Error",
                message: error instanceof Error ? error.message : "Unable to delete member",
                tone: "error",
              });
            }
            setConfirmingDeleteId(null);
          }
        }}
        onClose={() => setConfirmingDeleteId(null)}
      />
      <SettingsModal open={isSettingsOpen} trainer={trainer} initialTab={settingsTab} onClose={handleCloseSettings} />
      <ReportExportModal
        open={isExportOpen}
        initialSection={reportSection}
        members={members}
        attendance={reportAttendance}
        paymentReceipts={reportPaymentReceipts}
        renewalHistory={reportRenewalHistory}
        loadingData={reportHistoryLoading}
        dataError={reportHistoryError}
        onRetryData={handleRetryReportHistory}
        onImportMember={(input, requestId) => upsertMember(input, undefined, requestId)}
        onImportPayment={handleAddPaymentReceipt}
        onClose={handleCloseReports}
      />
      <Toast toast={toast} />
    </>
  );
}

function PreviewModeNotice() {
  return (
    <aside aria-label="Preview mode" className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-[12px] font-semibold leading-5 text-amber-900 sm:text-[13px]">
      Preview mode · You’re working with sample data. Changes reset when you reload, and SMS or WhatsApp messages aren’t sent.
    </aside>
  );
}

function DataLoadNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-3 text-amber-950 sm:px-6">
      <p className="text-sm font-semibold">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="focus-ring inline-flex min-h-10 items-center gap-2 rounded-[var(--radius-card)] border border-amber-300 bg-white px-3 text-sm font-bold text-amber-950 transition active:scale-[0.98]"
      >
        <RefreshCw size={15} />
        Refresh data
      </button>
    </div>
  );
}

interface InsightMetricProps {
  label: string;
  value: string;
  subtext: string;
  footer: string;
  tone: "pink" | "sky" | "green" | "amber";
  onClick?: () => void;
  active?: boolean;
}

function InsightMetric({ label, value, subtext, footer, tone, onClick, active }: InsightMetricProps) {
  const toneTextClass = tone === "green" ? "text-status-active" : tone === "amber" ? "text-status-due" : tone === "sky" ? "text-sky-700" : "text-brand-primary";

  return (
    <motion.button
      type="button"
      onClick={onClick}
      aria-pressed={Boolean(active)}
      className={`focus-ring min-h-[116px] min-w-0 rounded-[var(--radius-card)] border border-border-default px-3 py-3 text-left transition-colors sm:px-4 ${active ? "border-brand-primary bg-brand-primary-light/55" : "bg-white hover:bg-surface-raised"}`}
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.99 }}
    >
      <span className={`text-[10px] font-bold uppercase tracking-wide ${toneTextClass}`}>{label}</span>
      <p className="mt-2 truncate text-[20px] font-black leading-tight text-text-primary sm:text-[22px]" title={value}>{value}</p>
      <p className="mt-1 min-h-9 text-[12px] font-medium leading-4 text-text-secondary">{subtext}</p>
      <p className="mt-1 truncate text-[11px] font-semibold text-text-muted" title={footer}>{footer}</p>
    </motion.button>
  );
}

interface CommandMetricProps {
  icon: LucideIcon;
  label: string;
  value: string;
  subtext?: string;
  footer?: string;
  tone?: "neutral" | "amber" | "pink" | "green";
  index: number;
  wideMobile?: boolean;
}

function CommandMetric({ icon: Icon, label, value, subtext, footer, tone, index, wideMobile = false }: CommandMetricProps) {
  const toneClass = tone === "green" ? "bg-emerald-50 text-emerald-700" : tone === "amber" ? "bg-amber-50 text-amber-700" : tone === "pink" ? "bg-orange-50 text-orange-700" : "bg-sky-50 text-sky-700";

  return (
    <motion.div
      className={`flex min-h-[112px] min-w-0 flex-col justify-between rounded-2xl border border-border-default bg-brand-white p-3.5 transition-shadow hover:shadow-sm sm:min-h-[126px] sm:p-4 ${wideMobile ? "col-span-2 !min-h-0 flex-row items-center gap-3 sm:col-span-1 sm:min-h-[126px] sm:flex-col sm:items-stretch sm:gap-0" : ""}`}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, delay: index * 0.025 }}
    >
      <div className={wideMobile ? "min-w-0 flex-1 sm:block" : undefined}>
        <div className="flex items-start justify-between gap-1">
          <span className="pt-1 text-[11px] font-bold uppercase tracking-wide text-text-secondary">{label}</span>
          <div className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${toneClass}`}>
            <Icon size={17} />
          </div>
        </div>
        <p className={`truncate text-[22px] font-black leading-tight tracking-tight text-text-primary sm:text-[26px] ${wideMobile ? "mt-1 sm:mt-2" : "mt-2"}`} title={value}>{value}</p>
      </div>
      <div className={wideMobile ? "w-1/2 min-w-0 sm:w-auto" : undefined}>
        {subtext && (
          <p className="mt-2 text-[11px] font-medium leading-4 text-text-secondary">{subtext}</p>
        )}
        {footer && (
          <p className="mt-2 truncate text-[11px] font-semibold text-text-muted" title={footer}>
            {footer}
          </p>
        )}
      </div>
    </motion.div>
  );
}
