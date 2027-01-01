import { memo } from "react";
import { getMemberPendingAmount } from "../../lib/analytics";
import { formatCurrency, getDisplayMemberStatus } from "../../lib/utils";
import { MemberActivityTrend } from "./MemberActivityTrend";
import type { AttendanceEntry, Member } from "../../types";

interface DashboardVisualsProps {
  members: Member[];
  attendance: AttendanceEntry[];
  collectedThisMonth: number;
}

const statusColors = ["#b51248", "#dba177", "#4b967e", "#91838d"];

export const DashboardVisuals = memo(function DashboardVisuals({ members, attendance, collectedThisMonth }: DashboardVisualsProps) {
  const current = members.filter((member) => member.status !== "Deleted");
  const statuses = ["Active", "Expired", "Scheduled", "Suspended"].map((label, index) => ({
    label,
    count: current.filter((member) => getDisplayMemberStatus(member) === label).length,
    color: statusColors[index],
  }));
  const total = current.length;
  const circumference = 2 * Math.PI * 42;
  let offset = 0;
  const rings = statuses.map((status) => {
    const length = total > 0 ? (status.count / total) * circumference : 0;
    const ring = { ...status, length, offset };
    offset += length;
    return ring;
  });
  const plans = Array.from(current.reduce((counts, member) => {
    counts.set(member.planType, (counts.get(member.planType) ?? 0) + 1);
    return counts;
  }, new Map<string, number>()).entries()).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const maxPlan = Math.max(1, ...plans.map(([, count]) => count));
  const outstanding = current.reduce((sum, member) => sum + getMemberPendingAmount(member), 0);
  const clearCount = current.filter((member) => getMemberPendingAmount(member) === 0).length;
  const clearShare = total > 0 ? Math.round((clearCount / total) * 100) : 0;

  return (
    <section className="gym-visuals" aria-label="Gym performance charts">
      <div className="gym-visual-card">
        <div className="gym-visual-heading"><div><span className="gym-eyebrow">Membership</span><h2>Members at a glance</h2></div><span className="gym-visual-total">{total} total</span></div>
        <div className="gym-status-body">
          <div className="gym-donut" role="img" aria-label={statuses.map((item) => `${item.count} ${item.label.toLowerCase()}`).join(", ")}>
            <svg viewBox="0 0 100 100" aria-hidden="true">
              <circle cx="50" cy="50" r="42" fill="none" stroke="#343a48" strokeWidth="11" />
              {rings.map((ring) => ring.length > 0 && <circle key={ring.label} cx="50" cy="50" r="42" fill="none" stroke={ring.color} strokeWidth="11" strokeDasharray={`${ring.length} ${circumference - ring.length}`} strokeDashoffset={-ring.offset} transform="rotate(-90 50 50)" />)}
            </svg>
            <div className="gym-donut-center"><strong>{statuses[0]?.count ?? 0}</strong><span>active</span></div>
          </div>
          <div className="gym-status-legend">
            {statuses.map((status) => <div key={status.label}><span><i style={{ background: status.color }} />{status.label}</span><strong>{status.count}</strong></div>)}
          </div>
        </div>
      </div>
      <div className="gym-visual-card">
        <div className="gym-visual-heading"><div><span className="gym-eyebrow">Plan demand</span><h2>Most used plans</h2></div></div>
        <div className="gym-plan-bars">
          {plans.length === 0 ? <p className="gym-chart-empty">Add members to see the plan mix.</p> : plans.map(([label, count], index) => (
            <div className="gym-plan-row" key={label}>
              <div><span>{label}</span><strong>{count}</strong></div>
              <div className="gym-bar-track"><span style={{ width: `${(count / maxPlan) * 100}%`, background: statusColors[index] }} /></div>
            </div>
          ))}
        </div>
      </div>
      <div className="gym-visual-card gym-collection-card">
        <div className="gym-visual-heading"><div><span className="gym-eyebrow">Fees</span><h2>Collection picture</h2></div></div>
        <div className="gym-collection-values"><div><span>Received this month</span><strong>{formatCurrency(collectedThisMonth)}</strong></div><div><span>Still due</span><strong>{formatCurrency(outstanding)}</strong></div></div>
        <div className="gym-collection-track" role="img" aria-label={`${clearCount} of ${total} members have no outstanding balance`}><span style={{ width: `${clearShare}%` }} /></div>
        <p className="gym-chart-note">{clearCount} of {total} members have no fee due. Received amount covers this month only.</p>
      </div>
      <MemberActivityTrend members={members} attendance={attendance} />
    </section>
  );
});
