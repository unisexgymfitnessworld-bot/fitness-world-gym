import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, isApiConfigured } from "../lib/api";
import { getMemberPendingAmount } from "../lib/analytics";
import { sampleAttendance, sampleMembers, samplePaymentReceipts, sampleRenewalHistory } from "../lib/sampleData";
import { addDays, format, parseISO } from "date-fns";
import { daysUntil, getDisplayMemberStatus, getMemberActionDueDate, getMembershipStatus, normalizePaymentAmounts, toMember, isPlanLessThanOneMonth, todayISO } from "../lib/utils";
import type { AttendanceEntry, DashboardStats, Member, MemberInput, PaymentReceipt, PaymentReceiptInput, PaymentStatus, RenewalHistoryEntry, PlanType, PaymentMethod } from "../types";

interface MembersState {
  members: Member[];
  attendance: AttendanceEntry[];
  paymentReceipts: PaymentReceipt[];
  renewalHistory: RenewalHistoryEntry[];
  stats: DashboardStats;
  loading: boolean;
  loadError: string | null;
  loadFailed: boolean;
  lastSyncedAt: Date | null;
  retryLoad: () => void;
  loadMemberHistory: (memberId: string) => Promise<void>;
  loadMemberReceipts: (memberId: string, refresh?: boolean) => Promise<void>;
  upsertMember: (input: MemberInput, memberId?: string, signupId?: string) => Promise<Member>;
  upsertMembers: (inputs: MemberInput[], signupId?: string) => Promise<Member[]>;
  suspendMember: (memberId: string) => Promise<void>;
  deleteMember: (memberId: string) => Promise<void>;
  renewMember: (memberId: string, start: string, due: string, feesAmount: number, planType?: PlanType, paymentStatus?: PaymentStatus, partialPaidAmount?: number, paymentMethod?: PaymentMethod, idempotencyKey?: string) => Promise<void>;
  addVisit: (memberId: string, visitDate: string, weightKg?: number) => Promise<void>;
  addPaymentReceipt: (memberId: string, input: PaymentReceiptInput) => Promise<PaymentReceipt>;
}

function generateLocalReceiptNo(): string {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const suffix = crypto.randomUUID().slice(0, 4).toUpperCase();
  return `FW-R-${stamp}-${suffix}`;
}

function paymentStatusForAmounts(feesAmount: number, collectedAmount: number): PaymentStatus {
  if (feesAmount <= 0 || collectedAmount >= feesAmount) {
    return "Paid";
  }
  return collectedAmount > 0 ? "Partially Paid" : "Pending";
}

// Avoid rebuilding the dashboard on every poll when check-ins have not changed.
function keepUnchangedAttendance(current: AttendanceEntry[], next: AttendanceEntry[]): AttendanceEntry[] {
  if (current.length !== next.length) return next;
  return current.every((entry, index) => {
    const other = next[index];
    return other && entry.id === other.id && entry.memberId === other.memberId &&
      entry.visitDate === other.visitDate && entry.weightKg === other.weightKg;
  }) ? current : next;
}

export function useMembers(): MembersState {
  const [members, setMembers] = useState<Member[]>(isApiConfigured ? [] : sampleMembers);
  const [attendance, setAttendance] = useState<AttendanceEntry[]>(isApiConfigured ? [] : sampleAttendance);
  const [paymentReceipts, setPaymentReceipts] = useState<PaymentReceipt[]>(isApiConfigured ? [] : samplePaymentReceipts);
  const [renewalHistory, setRenewalHistory] = useState<RenewalHistoryEntry[]>(isApiConfigured ? [] : sampleRenewalHistory);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const loadedHistoryMemberIds = useRef(new Set<string>());
  const memberHistoryRequests = useRef(new Map<string, Promise<void>>());
  const loadedReceiptMemberIds = useRef(new Set<string>());
  const memberReceiptRequests = useRef(new Map<string, Promise<void>>());

  useEffect(() => {
    if (isApiConfigured) {
      let cancelled = false;
      async function loadLiveData(): Promise<void> {
        setLoading(true);
        setLoadFailed(false);
        try {
          const liveMembers = await api.members();
          if (!cancelled) {
            setMembers(liveMembers);
            setLoading(false);
          }

          const [latestAttendanceResult] = await Promise.allSettled([api.latestAttendance()]);
          if (!cancelled) {
            if (latestAttendanceResult.status === "fulfilled") {
              setAttendance((current) => keepUnchangedAttendance(current, [
                ...current.filter((entry) => loadedHistoryMemberIds.current.has(entry.memberId)),
                ...latestAttendanceResult.value.filter((entry) => !loadedHistoryMemberIds.current.has(entry.memberId)),
              ]));
            }
            if (latestAttendanceResult.status === "fulfilled") setLastSyncedAt(new Date());
            setLoadError(latestAttendanceResult.status === "rejected" ? "Recent check-in data could not be loaded. Refresh to try again." : null);
          }
        } catch (error) {
          console.error("Unable to load live member data", error);
          if (!cancelled) {
            setMembers([]);
            setLoadError("We couldn’t connect to your gym data. Check your connection, then refresh.");
            setLoadFailed(true);
            setLoading(false);
          }
        }
      }
      void loadLiveData();
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setTimeout(() => setLoading(false), 280);
    return () => window.clearTimeout(timer);
  }, [loadAttempt]);

  // Keep trainer workspaces fresh across multiple open devices without exposing
  // member tables directly to browser-side realtime subscriptions.
  useEffect(() => {
    if (!isApiConfigured) return;
    let cancelled = false;
    let inFlight = false;

    const refreshVisibleWorkspace = async () => {
      if (cancelled || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      const requestedAt = new Date().toISOString();
      const [membersResult, attendanceResult] = await Promise.allSettled([api.members(), api.latestAttendance()]);
      if (!cancelled && membersResult.status === "fulfilled") {
        const freshMembers = membersResult.value;
        setMembers((current) => {
          const existingById = new Map(current.map((member) => [member.id, member]));
          const freshIds = new Set(freshMembers.map((member) => member.id));
          const merged = freshMembers.map((fresh) => {
            const existing = existingById.get(fresh.id);
            return existing && existing.updatedAt >= fresh.updatedAt ? existing : fresh;
          });
          const next = [...merged, ...current.filter((member) => !freshIds.has(member.id) && member.updatedAt >= requestedAt)];
          return next.length === current.length && next.every((member, index) => member === current[index]) ? current : next;
        });
      }
      if (!cancelled && attendanceResult.status === "fulfilled") {
        setAttendance((current) => keepUnchangedAttendance(current, [
          ...current.filter((entry) => loadedHistoryMemberIds.current.has(entry.memberId)),
          ...attendanceResult.value.filter((entry) => !loadedHistoryMemberIds.current.has(entry.memberId)),
        ]));
      }
      if (!cancelled) {
        if (membersResult.status === "fulfilled" && attendanceResult.status === "fulfilled") {
          setLastSyncedAt(new Date());
          setLoadError(null);
        } else {
          setLoadError("Your latest gym data could not be fully refreshed. Check your connection and try again.");
        }
      }
      inFlight = false;
    };

    const timer = window.setInterval(() => void refreshVisibleWorkspace(), 30_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshVisibleWorkspace();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const loadMemberHistory = useCallback(async (memberId: string): Promise<void> => {
    if (!isApiConfigured || loadedHistoryMemberIds.current.has(memberId)) return;
    const existingRequest = memberHistoryRequests.current.get(memberId);
    if (existingRequest) return existingRequest;

    const request = Promise.all([api.attendance(memberId), api.renewalHistory(memberId)]).then(
      ([memberAttendance, memberRenewals]) => {
        setAttendance((current) => [
          ...memberAttendance,
          ...current.filter((entry) => entry.memberId !== memberId),
        ]);
        setRenewalHistory((current) => [
          ...memberRenewals,
          ...current.filter((entry) => entry.memberId !== memberId),
        ]);
        loadedHistoryMemberIds.current.add(memberId);
      },
    );
    memberHistoryRequests.current.set(memberId, request);
    try {
      await request;
    } finally {
      if (memberHistoryRequests.current.get(memberId) === request) {
        memberHistoryRequests.current.delete(memberId);
      }
    }
  }, []);

  const loadMemberReceipts = useCallback(async (memberId: string, refresh = false): Promise<void> => {
    if (!isApiConfigured || (!refresh && loadedReceiptMemberIds.current.has(memberId))) return;
    const existingRequest = memberReceiptRequests.current.get(memberId);
    if (existingRequest) return existingRequest;

    const request = api.paymentReceipts(memberId).then((memberReceipts) => {
      setPaymentReceipts((current) => {
        const byId = new Map(memberReceipts.map((receipt) => [receipt.id, receipt]));
        current.filter((receipt) => receipt.memberId === memberId).forEach((receipt) => {
          if (!byId.has(receipt.id)) byId.set(receipt.id, receipt);
        });
        return [
          ...Array.from(byId.values()).sort((a, b) => b.paidOn.localeCompare(a.paidOn) || b.createdAt.localeCompare(a.createdAt)),
          ...current.filter((receipt) => receipt.memberId !== memberId),
        ];
      });
      loadedReceiptMemberIds.current.add(memberId);
    });
    memberReceiptRequests.current.set(memberId, request);
    try {
      await request;
    } finally {
      if (memberReceiptRequests.current.get(memberId) === request) {
        memberReceiptRequests.current.delete(memberId);
      }
    }
  }, []);

  function retryLoad(): void {
    loadedHistoryMemberIds.current.clear();
    loadedReceiptMemberIds.current.clear();
    setLoadError(null);
    setLoadFailed(false);
    setLoading(true);
    setLoadAttempt((attempt) => attempt + 1);
  }

  const stats = useMemo<DashboardStats>(() => {
    const dueThisWeek = members.filter((member) => {
      const diff = daysUntil(getMemberActionDueDate(member));
      return member.status === "Active" && !isPlanLessThanOneMonth(member) && diff >= 0 && diff <= 7;
    }).length;

    return {
      total: members.filter((member) => member.status !== "Deleted").length,
      active: members.filter((member) => getDisplayMemberStatus(member) === "Active").length,
      dueThisWeek,
      pendingPayments: members.filter((member) => member.status !== "Deleted" && getMemberPendingAmount(member) > 0).length,
    };
  }, [members]);

  async function upsertMembers(inputs: MemberInput[], signupId?: string): Promise<Member[]> {
    const normalizedInputs = inputs.map((input) => ({
      ...input,
      ...normalizePaymentAmounts(input.feesAmount, input.paymentStatus, input.partialPaidAmount),
    }));
    if (isApiConfigured) {
      const savedMembers = await api.createMembers(normalizedInputs, signupId);
      const savedIds = new Set(savedMembers.map((member) => member.id));
      setMembers((current) => [...savedMembers, ...current.filter((member) => !savedIds.has(member.id))]);
      return savedMembers;
    }

    const savedMembers = normalizedInputs.reduce<Member[]>((created, input) => {
      const saved = toMember(input, [...created, ...members]);
      created.push(saved);
      return created;
    }, []);
    setMembers((current) => [...savedMembers, ...current]);
    const initialReceipts = savedMembers.flatMap((member, index) => {
      const amount = member.partialPaidAmount;
      if (amount <= 0) return [];
      return [{
        id: crypto.randomUUID(),
        memberId: member.id,
        receiptNo: generateLocalReceiptNo(),
        paidOn: todayISO(),
        membershipStart: member.membershipStart,
        amount,
        method: normalizedInputs[index]?.initialPaymentMethod ?? "Cash",
        note: "Initial membership payment",
        createdAt: new Date().toISOString(),
      }];
    });
    if (initialReceipts.length > 0) setPaymentReceipts((current) => [...initialReceipts, ...current]);
    return savedMembers;
  }

  async function upsertMember(input: MemberInput, memberId?: string, signupId?: string): Promise<Member> {
    const normalizedInput = {
      ...input,
      ...normalizePaymentAmounts(input.feesAmount, input.paymentStatus, input.partialPaidAmount),
    };
    if (isApiConfigured) {
      const savedMember = memberId ? await api.updateMember(memberId, normalizedInput) : await api.createMember(normalizedInput, signupId);
      setMembers((current) => memberId
        ? current.map((member) => member.id === memberId ? savedMember : member)
        : [savedMember, ...current.filter((member) => member.id !== savedMember.id)]);
      return savedMember;
    }

    if (!memberId) {
      const [savedMember] = await upsertMembers([normalizedInput]);
      if (!savedMember) {
        throw new Error("Unable to create member");
      }
      return savedMember;
    }

    let savedMember: Member;
    setMembers((current) => {
      const existing = current.find((member) => member.id === memberId);
      if (!existing) {
        savedMember = toMember(normalizedInput, current);
        return [savedMember, ...current];
      }

      savedMember = {
        ...existing,
        ...normalizedInput,
        joinDate: existing.joinDate,
        planType: existing.planType,
        membershipStart: existing.membershipStart,
        membershipDue: existing.membershipDue,
        feesAmount: existing.feesAmount,
        paymentStatus: existing.paymentStatus,
        partialPaidAmount: existing.partialPaidAmount,
        balanceAmount: existing.balanceAmount,
        bmi: toMember(normalizedInput, current).bmi,
        status: existing.status,
        smsReminderOptIn: normalizedInput.phone === existing.phone && normalizedInput.smsReminderOptIn,
        whatsappReminderOptIn: normalizedInput.phone === existing.phone && normalizedInput.whatsappReminderOptIn,
        whatsappReceiptOptIn: normalizedInput.phone === existing.phone && normalizedInput.whatsappReceiptOptIn,
        updatedAt: new Date().toISOString(),
      };
      return current.map((member) => (member.id === memberId ? savedMember : member));
    });
    return savedMember!;
  }

  async function suspendMember(memberId: string): Promise<void> {
    const target = members.find((member) => member.id === memberId);
    if (!target) throw new Error("Member not found");
    if (target.status === "Deleted") {
      throw new Error("Deleted members can’t be suspended or reactivated.");
    }
    if (isApiConfigured) {
      const suspended = await api.suspendMember(memberId);
      setMembers((current) => current.map((member) => (member.id === memberId ? suspended : member)));
      return;
    }

    setMembers((current) =>
      current.map((member) =>
        member.id === memberId
          ? {
              ...member,
              status: member.status === "Suspended" ? getMembershipStatus(member.membershipDue, member.paymentStatus, member.membershipStart) : "Suspended",
              updatedAt: new Date().toISOString(),
            }
          : member,
      ),
    );
  }

  async function deleteMember(memberId: string): Promise<void> {
    if (isApiConfigured) {
      const deleted = await api.deleteMember(memberId);
      setMembers((current) => current.map((member) => (member.id === memberId ? deleted : member)));
      return;
    }

    setMembers((current) =>
      current.map((member) =>
        member.id === memberId
          ? {
              ...member,
              status: "Deleted" as const,
              updatedAt: new Date().toISOString(),
            }
          : member,
      ),
    );
  }

  async function renewMember(memberId: string, start: string, due: string, feesAmount: number, planType?: PlanType, paymentStatus: PaymentStatus = "Pending", partialPaidAmount: number = 0, paymentMethod: PaymentMethod = "Cash", idempotencyKey?: string): Promise<void> {
    const currentMember = members.find((member) => member.id === memberId);
    if (!currentMember) throw new Error("Member not found");
    if (currentMember.status === "Deleted") throw new Error("Deleted members can’t be renewed.");
    if (isApiConfigured) {
      const renewed = await api.renewMember(memberId, start, due, feesAmount, planType, paymentStatus, partialPaidAmount, paymentMethod, idempotencyKey);
      setMembers((current) => current.map((member) => (member.id === memberId ? renewed : member)));
      try {
        const [updatedHistory, updatedReceipts] = await Promise.all([
          api.renewalHistory(memberId),
          api.paymentReceipts(memberId),
        ]);
        setRenewalHistory((current) => [
          ...updatedHistory,
          ...current.filter((entry) => entry.memberId !== memberId),
        ]);
        loadedHistoryMemberIds.current.add(memberId);
        setPaymentReceipts((current) => [
          ...updatedReceipts,
          ...current.filter((receipt) => receipt.memberId !== memberId),
        ]);
        loadedReceiptMemberIds.current.add(memberId);
      } catch (error) {
        console.warn("Unable to refresh renewal history and receipts", error);
      }
      return;
    }

    const oldMember = currentMember;
    const today = todayISO();
    if (oldMember.status === "Scheduled" && oldMember.membershipStart > today &&
        renewalHistory.some((entry) => entry.memberId === memberId && entry.newStartDate === oldMember.membershipStart)) {
      throw new Error("A next plan is already scheduled for this member.");
    }
    const priorPlanEnd = oldMember.paymentStatus === "Paid" ? oldMember.membershipDue
      : format(addDays(parseISO(oldMember.membershipDue), -1), "yyyy-MM-dd");
    const previousAccessUntil = getDisplayMemberStatus(oldMember) === "Active" &&
      oldMember.membershipStart <= today && start > today && priorPlanEnd >= today
      ? [priorPlanEnd, format(addDays(parseISO(start), -1), "yyyy-MM-dd")].sort()[0]
      : undefined;

    // Derive local partial/balance amounts matching the backend logic
    const payment = normalizePaymentAmounts(feesAmount, paymentStatus, partialPaidAmount);
    const safePartial = payment.partialPaidAmount;
    const balanceAmount = payment.balanceAmount;
    const openingBalanceAmount = Math.max(oldMember.balanceAmount, 0);

    const renewalEntry: RenewalHistoryEntry = {
      id: crypto.randomUUID(),
      memberId,
      oldPlanType: oldMember.planType,
      newPlanType: planType ?? oldMember.planType,
      oldStartDate: oldMember.membershipStart,
      oldDueDate: oldMember.membershipDue,
      newStartDate: start,
      newDueDate: due,
      amount: feesAmount,
      paymentStatus: payment.paymentStatus,
      renewedOn: today,
      createdAt: new Date().toISOString(),
    };

    const receiptEntry: PaymentReceipt = {
      id: crypto.randomUUID(),
      memberId,
      receiptNo: generateLocalReceiptNo(),
      paidOn: today,
      membershipStart: start,
      amount: safePartial,
      method: paymentMethod,
      note: `Membership Renewal: ${planType ?? oldMember.planType} plan (${start} to ${due})`,
      createdAt: new Date().toISOString(),
    };

    setMembers((current) =>
      current.map((member) =>
        member.id === memberId
          ? {
              ...member,
              planType: planType ?? member.planType,
              membershipStart: start,
              membershipDue: due,
              feesAmount,
              paymentStatus: payment.paymentStatus,
              partialPaidAmount: safePartial,
              openingBalanceAmount,
              balanceAmount: openingBalanceAmount + balanceAmount,
              previousAccessUntil,
              status: member.status === "Suspended" ? "Suspended" : getMembershipStatus(due, payment.paymentStatus, start),
              smsSent3days: false,
              updatedAt: new Date().toISOString(),
            }
          : member,
      ),
    );
    setRenewalHistory((current) => [renewalEntry, ...current]);
    if (safePartial > 0) {
      setPaymentReceipts((current) => [receiptEntry, ...current]);
    }
  }

  async function addVisit(memberId: string, visitDate: string, weightKg?: number): Promise<void> {
    const member = members.find((candidate) => candidate.id === memberId);
    if (!member) throw new Error("Member not found");
    const today = todayISO();
    if (visitDate > today) {
      throw new Error("A visit can’t be recorded for a future date.");
    }
    const priorPlanPeriods = renewalHistory
      .filter((entry) => entry.memberId === memberId)
      .map((entry) => ({ start: entry.oldStartDate, end: entry.oldDueDate }));
    const withinMembershipPeriod = (visitDate >= member.membershipStart && visitDate <= member.membershipDue) ||
      priorPlanPeriods.some((period) => visitDate >= period.start && visitDate <= period.end);
    if (!isApiConfigured && !withinMembershipPeriod) {
      throw new Error("Choose a date within this member’s membership period.");
    }
    if (!isApiConfigured && visitDate === today && getDisplayMemberStatus(member) !== "Active") {
      throw new Error("This member can’t check in today while their membership is inactive.");
    }
    if (attendance.some((entry) => entry.memberId === memberId && entry.visitDate === visitDate)) {
      throw new Error("A visit is already logged for this member on that date.");
    }
    const visit = isApiConfigured
      ? await api.createAttendance(memberId, visitDate, weightKg)
      : {
          id: crypto.randomUUID(),
          memberId,
          visitDate,
          weightKg,
          createdAt: new Date().toISOString(),
        };
    setAttendance((current) => [visit, ...current]);
  }

  async function addPaymentReceipt(memberId: string, input: PaymentReceiptInput): Promise<PaymentReceipt> {
    if (isApiConfigured) {
      const result = await api.createPaymentReceipt(memberId, input);
      setPaymentReceipts((current) => [
        result.receipt,
        ...current.filter((receipt) => receipt.memberId !== memberId || receipt.id !== result.receipt.id),
      ]);
      setMembers((current) => current.map((member) => (member.id === memberId ? result.member : member)));
      void loadMemberReceipts(memberId, true).catch(() => {});
      return result.receipt;
    }

    const member = members.find((candidate) => candidate.id === memberId);
    if (!member) {
      throw new Error("Member not found");
    }

    const existingReceiptTotal = paymentReceipts
      .filter((receipt) => receipt.memberId === memberId && (
        receipt.membershipStart === member.membershipStart ||
        (!receipt.membershipStart && receipt.paidOn >= member.membershipStart)
      ))
      .reduce((sum, receipt) => sum + Math.max(receipt.amount - (receipt.openingBalanceAmount ?? 0), 0), 0);
    const legacyCollectedAmount = Math.max(0, Math.min(member.partialPaidAmount - existingReceiptTotal, member.feesAmount));
    const collectedBeforeReceipt = legacyCollectedAmount + existingReceiptTotal;
    const currentCycleBalance = Math.max(member.feesAmount - collectedBeforeReceipt, 0);
    const currentBalance = Math.max(member.openingBalanceAmount, 0) + currentCycleBalance;

    if (currentBalance <= 0) {
      throw new Error("This member has no pending balance");
    }
    if (input.amount > currentBalance) {
      throw new Error(`Payment cannot exceed the pending balance of ₹${currentBalance}`);
    }

    const openingApplied = Math.min(Math.max(member.openingBalanceAmount ?? 0, 0), input.amount);
    const currentApplied = input.amount - openingApplied;
    const collectedAmount = collectedBeforeReceipt + currentApplied;
    const receipt: PaymentReceipt = {
      id: crypto.randomUUID(),
      memberId,
      receiptNo: input.receiptNo?.trim() || generateLocalReceiptNo(),
      paidOn: input.paidOn,
      membershipStart: member.membershipStart,
      amount: input.amount,
      openingBalanceAmount: openingApplied,
      method: input.method,
      note: [input.note?.trim(), openingApplied > 0 ? "Prior balance collected first" : ""].filter(Boolean).join(" · "),
      createdAt: new Date().toISOString(),
    };

    setPaymentReceipts((current) => [receipt, ...current]);
    setMembers((current) =>
      current.map((candidate) =>
        candidate.id === memberId
          ? {
              ...candidate,
              partialPaidAmount: Math.min(collectedAmount, candidate.feesAmount),
              openingBalanceAmount: Math.max((candidate.openingBalanceAmount ?? 0) - openingApplied, 0),
              balanceAmount: Math.max((candidate.openingBalanceAmount ?? 0) - openingApplied, 0) + Math.max(candidate.feesAmount - collectedAmount, 0),
              paymentStatus: paymentStatusForAmounts(candidate.feesAmount, collectedAmount),
              status: candidate.status === "Deleted" || candidate.status === "Suspended"
                ? candidate.status
                : getMembershipStatus(candidate.membershipDue, paymentStatusForAmounts(candidate.feesAmount, collectedAmount), candidate.membershipStart),
              updatedAt: new Date().toISOString(),
            }
          : candidate,
      ),
    );
    return receipt;
  }

  return {
    members,
    attendance,
    paymentReceipts,
    renewalHistory,
    stats,
    loading,
    loadError,
    loadFailed,
    lastSyncedAt,
    retryLoad,
    loadMemberHistory,
    loadMemberReceipts,
    upsertMember,
    upsertMembers,
    suspendMember,
    deleteMember,
    renewMember,
    addVisit,
    addPaymentReceipt,
  };
}
