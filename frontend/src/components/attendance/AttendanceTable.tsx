import { useEffect, useRef, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { motion } from "motion/react";
import { daysUntil, formatDisplayDate, todayISO } from "../../lib/utils";
import type { AttendanceEntry, GymClosure, MemberStatus } from "../../types";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

interface AttendanceTableProps {
  memberId: string;
  membershipStart: string;
  membershipPeriods: Array<{ start: string; end: string }>;
  memberStatus: MemberStatus;
  attendance: AttendanceEntry[];
  closures?: GymClosure[];
  onAddVisit: (memberId: string, visitDate: string, weightKg?: number) => Promise<void>;
}

export function AttendanceTable({ memberId, membershipStart, membershipPeriods, memberStatus, attendance, closures = [], onAddVisit }: AttendanceTableProps) {
  const [visitDate, setVisitDate] = useState(todayISO());
  const [weight, setWeight] = useState("");
  const [saving, setSaving] = useState(false);
  const visitSubmissionInFlight = useRef(false);
  const visits = attendance
    .filter((entry) => entry.memberId === memberId)
    .sort((a, b) => b.visitDate.localeCompare(a.visitDate));
  const visitAlreadyLogged = visits.some((entry) => entry.visitDate === visitDate);
  const minVisitDate = membershipPeriods.reduce((earliest, period) => period.start < earliest ? period.start : earliest, membershipStart);
  const maxVisitDate = todayISO();
  const visitWithinPlan = membershipPeriods.some((period) => visitDate >= period.start && visitDate <= period.end);
  const namedClosure = closures.find((closure) => closure.closureDate === visitDate);
  const isSunday = visitDate ? new Date(`${visitDate}T00:00:00.000Z`).getUTCDay() === 0 : false;
  const gymIsClosed = Boolean(namedClosure) || isSunday;

  useEffect(() => {
    setVisitDate(todayISO());
    setWeight("");
    setSaving(false);
  }, [memberId]);

  async function submitVisit(): Promise<void> {
    if (saving || visitSubmissionInFlight.current || visitAlreadyLogged) return;
    const parsedWeight = weight ? Number(weight) : undefined;
    visitSubmissionInFlight.current = true;
    setSaving(true);
    try {
      await onAddVisit(memberId, visitDate, Number.isFinite(parsedWeight) ? parsedWeight : undefined);
      setWeight("");
    } catch {
      // The parent shows the actionable save error; keep the form values for correction.
    } finally {
      visitSubmissionInFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <section className="grid gap-3 lg:gap-4">
      <div className="studio-card grid gap-2 rounded-[var(--radius-card)] p-3 md:grid-cols-[1fr_1fr_auto] lg:gap-3 lg:p-4 print:hidden">
        <Input label="Visit Date" className="studio-input" type="date" min={minVisitDate} max={maxVisitDate} value={visitDate} onChange={(event) => setVisitDate(event.target.value)} />
        <Input label="Weight kg" className="studio-input" type="number" step="0.01" min="20" max="250" value={weight} onChange={(event) => setWeight(event.target.value)} />
        <Button className="self-end" onClick={() => void submitVisit()} disabled={saving || gymIsClosed || memberStatus === "Deleted" || (visitDate === todayISO() && memberStatus !== "Active") || !visitWithinPlan || visitDate > maxVisitDate || visitAlreadyLogged}>
          {saving ? <Loader2 size={17} className="animate-spin" /> : <Sparkles size={17} />}
          {saving ? "Saving visit" : visitAlreadyLogged ? "Already logged" : "Log visit"}
        </Button>
      </div>
      {!visitWithinPlan || visitDate > maxVisitDate ? (
        <p role="status" className="text-sm font-medium text-text-secondary">Choose a date inside one of this member’s plan periods.</p>
      ) : null}
      {gymIsClosed ? (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">
          {namedClosure ? `${namedClosure.name}: the gym is closed.` : "The gym is closed on Sundays."} Membership dates still follow the calendar.
        </p>
      ) : null}

      <motion.div
        className="studio-card overflow-hidden rounded-[var(--radius-card)]"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, delay: 0.2 }}
      >
        <table className="w-full border-collapse text-left">
          <thead className="bg-surface-overlay">
            <tr>
              <th className="px-3 py-2.5 text-[12px] font-bold uppercase tracking-wider text-text-muted lg:px-4 lg:py-3 lg:text-[13px]">Date</th>
              <th className="px-3 py-2.5 text-[12px] font-bold uppercase tracking-wider text-text-muted lg:px-4 lg:py-3 lg:text-[13px]">Weight</th>
              <th className="px-3 py-2.5 text-[12px] font-bold uppercase tracking-wider text-text-muted lg:px-4 lg:py-3 lg:text-[13px]">Days Ago</th>
            </tr>
          </thead>
          <tbody>
            {visits.length === 0 ? (
              <tr>
                <td className="px-3 py-4 text-[14px] text-text-secondary lg:px-4 lg:py-5 lg:text-[15px]" colSpan={3}>
                  <div className="flex items-center gap-3 py-2">
                    <span className="grid h-10 w-10 place-items-center rounded-full bg-brand-primary-light text-brand-primary"><Sparkles size={17} /></span>
                    <span>
                      <span className="block font-semibold text-text-primary">Start their visit history</span>
                      <span className="block text-sm text-text-secondary">Log a check-in above and keep their progress in one place.</span>
                    </span>
                  </div>
                </td>
              </tr>
            ) : (
              visits.map((entry) => (
                <tr key={entry.id} className="zebra-row border-t border-border-default">
                  <td className="px-3 py-2.5 text-[14px] font-semibold text-text-primary lg:px-4 lg:py-3 lg:text-[15px]">{formatDisplayDate(entry.visitDate)}</td>
                  <td className="px-3 py-2.5 text-[14px] text-text-secondary lg:px-4 lg:py-3 lg:text-[15px]">{entry.weightKg ? `${entry.weightKg} kg` : "Not recorded"}</td>
                  <td className="px-3 py-2.5 text-[14px] text-text-secondary lg:px-4 lg:py-3 lg:text-[15px]">{Math.abs(daysUntil(entry.visitDate))}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </motion.div>
    </section>
  );
}
