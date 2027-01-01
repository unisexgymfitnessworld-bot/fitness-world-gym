import { useCallback, useEffect, useState } from "react";
import { Check, Clock3, MessageCircle, RefreshCw, ShieldCheck, UserRound, X } from "lucide-react";
import { api, isApiConfigured } from "../../lib/api";
import { formatCurrency, todayISO } from "../../lib/utils";
import { paymentMethodOptions, type Member, type PaymentClaim, type PaymentMethod } from "../../types";
import { Button } from "../ui/Button";

interface PaymentClaimsQueueProps {
  members: Member[];
  onResolved: () => void;
}

export function PaymentClaimsQueue({ members, onResolved }: PaymentClaimsQueueProps) {
  const [claims, setClaims] = useState<PaymentClaim[]>([]);
  const [loading, setLoading] = useState(isApiConfigured);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [memberSelections, setMemberSelections] = useState<Record<string, string>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [methods, setMethods] = useState<Record<string, PaymentMethod>>({});
  const [paidDates, setPaidDates] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadClaims = useCallback(async (quiet = false) => {
    if (!isApiConfigured) return;
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const next = await api.paymentClaims();
      setClaims(next);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load WhatsApp payment claims.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadClaims();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadClaims(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [loadClaims]);

  async function reviewClaim(claim: PaymentClaim, action: "approve" | "reject") {
    const memberId = memberSelections[claim.id] ?? claim.memberId ?? "";
    const amount = Number(amounts[claim.id]);
    if (action === "approve" && (!memberId || !Number.isFinite(amount) || amount < 1)) {
      setError("Choose the member and enter the amount you verified before approving this payment.");
      return;
    }
    const confirmed = action === "approve"
      ? window.confirm(`Record ${formatCurrency(amount)} as verified for the selected member? A receipt will be created.`)
      : window.confirm("Mark this WhatsApp payment claim as not approved?");
    if (!confirmed) return;

    setBusyId(claim.id);
    setError(null);
    try {
      await api.reviewPaymentClaim(claim.id, {
        action,
        ...(action === "approve" ? {
          memberId,
          amount,
          method: methods[claim.id] ?? "UPI",
          paidOn: paidDates[claim.id] ?? todayISO(),
        } : {}),
      });
      setClaims((current) => current.filter((item) => item.id !== claim.id));
      onResolved();
    } catch (reviewError) {
      setError(reviewError instanceof Error ? reviewError.message : "Could not review this payment claim.");
    } finally {
      setBusyId(null);
    }
  }

  const eligibleMembers = members.filter((member) => member.status !== "Deleted");

  return (
    <section className="studio-card overflow-hidden rounded-[var(--radius-panel)] p-4 sm:p-5 lg:p-6" aria-labelledby="payment-claims-heading">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3 sm:mb-5">
        <div>
          <div className="flex items-center gap-2 text-brand-primary">
            <MessageCircle size={16} />
            <p className="text-[11px] font-bold uppercase tracking-wider">Trainer verification</p>
          </div>
          <h2 id="payment-claims-heading" className="mt-1 text-[20px] font-black leading-tight text-text-primary sm:text-[22px]">WhatsApp payment claims</h2>
          <p className="mt-1 max-w-2xl text-[13px] font-medium text-text-secondary">Members can message the gym number after paying. Check your bank, UPI, or cash record before you create a receipt.</p>
        </div>
        <div className="flex items-center gap-2">
          {claims.length > 0 && <span className="rounded-full bg-amber-50 px-3 py-1.5 text-[12px] font-black text-amber-800">{claims.length} to review</span>}
          <Button variant="secondary" className="!min-h-10 !px-3 !py-2 text-[12px]" onClick={() => void loadClaims(true)} disabled={refreshing} aria-label="Refresh payment claims">
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} /> Refresh
          </Button>
        </div>
      </header>

      {error && <p role="alert" className="mb-4 rounded-[var(--radius-card)] border border-red-200 bg-red-50 px-3.5 py-3 text-[13px] font-semibold text-red-800">{error}</p>}

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2" aria-label="Loading payment claims">
          {[0, 1].map((item) => <div key={item} className="h-36 animate-pulse rounded-[var(--radius-card)] bg-surface-raised" />)}
        </div>
      ) : claims.length === 0 ? (
        <div className="grid justify-items-center rounded-[var(--radius-card)] border border-dashed border-border-default bg-surface-raised px-4 py-7 text-center sm:py-8">
          <span className="grid h-12 w-12 place-items-center rounded-full bg-emerald-50 text-emerald-700"><ShieldCheck size={24} /></span>
          <p className="mt-3 text-[15px] font-bold text-text-primary">No payment claims waiting</p>
          <p className="mt-1 max-w-lg text-[13px] font-medium leading-5 text-text-secondary">A member’s WhatsApp “paid” message will show up here. GymOS keeps the balance open until a trainer verifies the payment and approves it.</p>
        </div>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {claims.map((claim) => {
            const selectedMemberId = memberSelections[claim.id] ?? claim.memberId ?? "";
            const selectedMember = eligibleMembers.find((member) => member.id === selectedMemberId);
            return (
              <article key={claim.id} className="grid min-w-0 gap-3 rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-3.5 sm:p-4">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><UserRound size={18} /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[14px] font-black text-text-primary">{claim.memberName ?? "Member not matched"}</p>
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-text-muted"><Clock3 size={13} />{new Date(claim.receivedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}</span>
                    </div>
                    <p className="mt-0.5 font-mono text-[12px] font-semibold text-text-secondary">{claim.senderPhone}{claim.memberRegNo ? ` · ${claim.memberRegNo}` : ""}</p>
                    <p className="mt-2 rounded-lg border border-border-default bg-brand-white px-3 py-2 text-[13px] font-medium leading-5 text-text-secondary">“{claim.message}”</p>
                  </div>
                </div>

                <label className="grid gap-1.5 text-[11px] font-bold uppercase tracking-wide text-text-muted">
                  Member
                  <select className="studio-input min-h-10 rounded-lg px-3 text-[13px] font-semibold normal-case tracking-normal text-text-primary" value={selectedMemberId} onChange={(event) => setMemberSelections((current) => ({ ...current, [claim.id]: event.target.value }))}>
                    <option value="">Select member</option>
                    {eligibleMembers.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.regNo}</option>)}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <label className="grid gap-1.5 text-[11px] font-bold uppercase tracking-wide text-text-muted">
                    Verified amount
                    <input className="studio-input min-h-10 rounded-lg px-3 text-[13px] font-semibold normal-case tracking-normal text-text-primary" inputMode="decimal" type="number" min="1" max="1000000" step="0.01" placeholder="Enter amount" value={amounts[claim.id] ?? ""} onChange={(event) => setAmounts((current) => ({ ...current, [claim.id]: event.target.value }))} />
                  </label>
                  <label className="grid gap-1.5 text-[11px] font-bold uppercase tracking-wide text-text-muted">
                    Method
                    <select className="studio-input min-h-10 rounded-lg px-3 text-[13px] font-semibold normal-case tracking-normal text-text-primary" value={methods[claim.id] ?? "UPI"} onChange={(event) => setMethods((current) => ({ ...current, [claim.id]: event.target.value as PaymentMethod }))}>
                      {paymentMethodOptions.map((method) => <option key={method} value={method}>{method}</option>)}
                    </select>
                  </label>
                  <label className="col-span-2 grid gap-1.5 text-[11px] font-bold uppercase tracking-wide text-text-muted sm:col-span-1">
                    Paid on
                    <input className="studio-input min-h-10 rounded-lg px-3 text-[13px] font-semibold normal-case tracking-normal text-text-primary" type="date" max={todayISO()} value={paidDates[claim.id] ?? todayISO()} onChange={(event) => setPaidDates((current) => ({ ...current, [claim.id]: event.target.value }))} />
                  </label>
                </div>

                {selectedMember && <p className="text-[12px] font-semibold text-text-secondary">Current open balance: <span className="font-black text-text-primary">{formatCurrency(selectedMember.balanceAmount)}</span></p>}
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="secondary" className="!min-h-10 !px-3 !py-2 text-[12px]" onClick={() => void reviewClaim(claim, "reject")} disabled={busyId === claim.id}>
                    <X size={15} /> Not approved
                  </Button>
                  <Button className="!min-h-10 !px-3 !py-2 text-[12px]" onClick={() => void reviewClaim(claim, "approve")} disabled={busyId === claim.id || !selectedMemberId || !amounts[claim.id]}>
                    <Check size={15} /> {busyId === claim.id ? "Saving…" : "Verify & record"}
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
