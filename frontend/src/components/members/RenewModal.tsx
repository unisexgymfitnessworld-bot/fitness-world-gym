import { useEffect, useRef, useState } from "react";
import { paymentMethodOptions, type Member, type PaymentMethod, type PaymentStatus, type PlanType } from "../../types";
import { getMemberPendingAmount } from "../../lib/analytics";
import { calculateRenewalDueDate, calculateNextRenewalStart, cn, formatCurrency } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";

interface RenewModalProps {
  open: boolean;
  member: Member;
  onClose: () => void;
  onConfirm: (memberId: string, start: string, due: string, feesAmount: number, planType: PlanType, paymentStatus: PaymentStatus, partialPaidAmount: number, paymentMethod: PaymentMethod, idempotencyKey: string) => Promise<void>;
}

const planOptions: PlanType[] = ["1 Month", "2 Months", "3 Months", "6 Months", "1 Year", "Custom"];

export function RenewModal({ open, member, onClose, onConfirm }: RenewModalProps) {
  const [planType, setPlanType] = useState<PlanType>(member.planType);
  const [membershipStart, setMembershipStart] = useState<string>(() => calculateNextRenewalStart(member));
  const [membershipDue, setMembershipDue] = useState<string>(() =>
    calculateRenewalDueDate(calculateNextRenewalStart(member), member.planType, member)
  );
  const [feesAmount, setFeesAmount] = useState<number>(member.feesAmount);
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>("Pending");
  const [partialPaidAmount, setPartialPaidAmount] = useState<number>(0);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("Cash");
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const renewalSubmissionInFlight = useRef(false);
  const renewalRequest = useRef<{ fingerprint: string; key: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    if (!renewalRequest.current) {
      const nextStart = calculateNextRenewalStart(member);
      setPlanType(member.planType);
      setMembershipStart(nextStart);
      setMembershipDue(calculateRenewalDueDate(nextStart, member.planType, member));
      setFeesAmount(member.feesAmount);
      setPaymentStatus("Pending");
      setPartialPaidAmount(0);
      setPaymentMethod("Cash");
      setFormError(null);
    }
    setLoading(false);
  }, [open, member.id]);

  // Auto-calculate due date when start date or plan type changes
  useEffect(() => {
    if (planType !== "Custom" && membershipStart) {
      setMembershipDue(calculateRenewalDueDate(membershipStart, planType, member));
    }
  }, [membershipStart, member.id, member.membershipDue, member.membershipStart, member.planType, planType]);

  // Reset partial amount when payment status changes away from Partially Paid
  useEffect(() => {
    if (paymentStatus !== "Partially Paid") {
      setPartialPaidAmount(0);
    }
  }, [paymentStatus]);

  useEffect(() => {
    if (paymentStatus === "Partially Paid" && feesAmount <= 1) {
      setPaymentStatus(feesAmount === 0 ? "Paid" : "Pending");
    }
  }, [feesAmount, paymentStatus]);

  // Only set default fees when the modal first opens (not on every plan change)
  // This prevents overwriting custom amounts trainers have entered

  async function handleRenewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading || renewalSubmissionInFlight.current) return;
    setFormError(null);
    if (membershipDue < membershipStart) {
      setFormError("The plan end date must be on or after its start date.");
      return;
    }
    if (feesAmount < 0 || !Number.isFinite(feesAmount)) {
      setFormError("Enter a valid membership fee.");
      return;
    }
    if (paymentStatus === "Partially Paid" && (partialPaidAmount < 1 || partialPaidAmount >= feesAmount)) {
      setFormError("Collected amount must be greater than zero and less than the full fee.");
      return;
    }
    renewalSubmissionInFlight.current = true;
    setLoading(true);
    const requestValues = {
      memberId: member.id,
      membershipStart,
      membershipDue,
      feesAmount,
      planType,
      paymentStatus,
      partialPaidAmount: paymentStatus === "Partially Paid" ? partialPaidAmount : 0,
      paymentMethod,
    };
    const fingerprint = JSON.stringify(requestValues);
    const requestKey = renewalRequest.current?.fingerprint === fingerprint
      ? renewalRequest.current.key
      : crypto.randomUUID();
    renewalRequest.current = { fingerprint, key: requestKey };
    try {
      await onConfirm(
        member.id,
        membershipStart,
        membershipDue,
        feesAmount,
        planType,
        paymentStatus,
        requestValues.partialPaidAmount,
        paymentMethod,
        requestKey,
      );
      renewalRequest.current = null;
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Renewal could not be confirmed. Check the member record before trying again.");
    } finally {
      renewalSubmissionInFlight.current = false;
      setLoading(false);
    }
  }

  const isCustomPlan = planType === "Custom";
  const isPartiallyPaid = paymentStatus === "Partially Paid";
  const currentOpenBalance = getMemberPendingAmount(member);
  const renewalCycleBalance = feesAmount <= 0 || paymentStatus === "Paid"
    ? 0
    : paymentStatus === "Pending"
      ? Math.max(0, feesAmount)
      : Math.max(0, feesAmount - partialPaidAmount);
  const postRenewalBalance = currentOpenBalance + renewalCycleBalance;

  return (
    <Modal open={open} title="Renew Membership" onClose={onClose} closeDisabled={loading}>
      <form onSubmit={handleRenewSubmit} className="flex flex-col gap-4">
        <div className="rounded-[var(--radius-card)] bg-brand-primary-light/40 border border-brand-primary/10 p-3 lg:p-4 text-brand-primary">
          <p className="text-[12px] font-bold uppercase tracking-wider">Current Membership Info</p>
          <div className="mt-2 text-[14px] font-bold grid grid-cols-2 gap-2">
            <div>
              <span className="text-[11px] font-semibold text-text-muted block">REG NO</span>
              {member.regNo}
            </div>
            <div>
              <span className="text-[11px] font-semibold text-text-muted block">MEMBER NAME</span>
              {member.name}
            </div>
            <div>
              <span className="text-[11px] font-semibold text-text-muted block">CURRENT PLAN</span>
              {member.planType} ({formatCurrency(member.feesAmount)})
            </div>
            <div>
              <span className="text-[11px] font-semibold text-text-muted block">EXPIRED ON</span>
              {member.membershipDue}
            </div>
          </div>
          {currentOpenBalance > 0 && (
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-amber-900">
              Carried prior balance: <strong>{formatCurrency(currentOpenBalance)}</strong> remains payable after renewal (total open balance: <strong>{formatCurrency(postRenewalBalance)}</strong>).
            </div>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px] text-text-primary">
            New Plan Type
            <select
              className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3"
              value={planType}
              onChange={(e) => setPlanType(e.target.value as PlanType)}
            >
              {planOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>

          <Input
            label="Plan Start Date"
            type="date"
            required
            value={membershipStart}
            onChange={(e) => setMembershipStart(e.target.value)}
          />

          <Input
            label={isCustomPlan ? "Plan End Date (Custom)" : "Plan End Date (Auto)"}
            type="date"
            required
            readOnly={!isCustomPlan}
            value={membershipDue}
            onChange={(e) => setMembershipDue(e.target.value)}
            className={cn(!isCustomPlan && "bg-slate-50 cursor-not-allowed text-text-muted")}
          />

          <Input
            label="Renewal Fees (₹)"
            type="number"
            required
            min="0"
            step="1"
            value={feesAmount}
            onChange={(e) => setFeesAmount(Number(e.target.value))}
          />

          {/* ── Payment Status ── Trainer must explicitly select; no longer auto-set to Paid */}
          <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px] text-text-primary sm:col-span-2">
            Payment Status
            <select
              className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3"
              value={paymentStatus}
              onChange={(e) => setPaymentStatus(e.target.value as PaymentStatus)}
            >
              <option value="Paid">✅ Paid – Member has paid in full</option>
              <option value="Pending">⏳ Pending – Payment not yet collected</option>
              <option value="Partially Paid" disabled={feesAmount <= 1}>💰 Partially Paid – Member paid part of the fees</option>
            </select>
            {paymentStatus === "Pending" && (
              <p className="text-[12px] font-normal text-amber-600 mt-1">
                ⚠️ Status will be saved as <strong>Pending</strong>. Update once the member pays.
              </p>
            )}
          </label>

          {/* ── Partial amount input (only shown when Partially Paid) ── */}
          {isPartiallyPaid && (
            <Input
              label={`Amount Collected (₹) — Remaining Balance: ₹${Math.max(feesAmount - partialPaidAmount, 0)}`}
              type="number"
              required
              min="1"
              max={feesAmount - 1}
              step="1"
              value={partialPaidAmount || ""}
              onChange={(e) => setPartialPaidAmount(Number(e.target.value))}
              className="sm:col-span-2"
            />
          )}
          {paymentStatus !== "Pending" ? (
            <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px] text-text-primary sm:col-span-2">
              Payment Method
              <select className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as PaymentMethod)}>
                {paymentMethodOptions.map((option) => <option key={option}>{option}</option>)}
              </select>
              <span className="text-[12px] font-medium text-text-muted">Confirm the cash or transfer outside GymOS first. The renewal receipt records your entry; it does not verify UPI or bank payments.</span>
            </label>
          ) : null}
        </div>

        {formError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{formError}</p>}

        <div className="mt-4 flex justify-end gap-3 border-t border-border-default pt-4">
          <Button variant="secondary" type="button" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button type="submit" disabled={loading} className="!bg-brand-primary hover:!bg-brand-primary/90">
            {loading ? "Renewing..." : "Confirm Renewal"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
