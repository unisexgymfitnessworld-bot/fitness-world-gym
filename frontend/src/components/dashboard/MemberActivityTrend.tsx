import { useMemo } from "react";
import { format, startOfMonth, subMonths } from "date-fns";
import type { AttendanceEntry, Member } from "../../types";

interface MemberActivityTrendProps {
  members: Member[];
  attendance: AttendanceEntry[];
}

export function MemberActivityTrend({ members, attendance }: MemberActivityTrendProps) {
  const months = useMemo(() => {
    const buckets = Array.from({ length: 6 }, (_, index) => {
      const date = startOfMonth(subMonths(new Date(), 5 - index));
      return { key: format(date, "yyyy-MM"), label: format(date, "MMM"), registrations: 0, visits: 0 };
    });
    const byMonth = new Map(buckets.map((bucket) => [bucket.key, bucket]));
    for (const member of members) {
      const bucket = byMonth.get(member.joinDate.slice(0, 7));
      if (bucket && member.status !== "Deleted") bucket.registrations++;
    }
    for (const visit of attendance) {
      const bucket = byMonth.get(visit.visitDate.slice(0, 7));
      if (bucket) bucket.visits++;
    }
    return buckets;
  }, [members, attendance]);
  const maxRegistrations = Math.max(1, ...months.map((month) => month.registrations));
  const maxVisits = Math.max(1, ...months.map((month) => month.visits));
  const totalRegistrations = months.reduce((sum, month) => sum + month.registrations, 0);
  const totalVisits = months.reduce((sum, month) => sum + month.visits, 0);

  return (
    <section className="gym-visual-card gym-activity-card" aria-label="Member registrations and visits over the last six months">
      <div className="gym-visual-heading">
        <div>
          <span className="gym-eyebrow">Gym activity · last 6 months</span>
          <h2>Visits and new members</h2>
        </div>
        <div className="gym-activity-totals">
          <span><i className="gym-activity-key gym-activity-key-visits" />{totalVisits} visits</span>
          <span><i className="gym-activity-key gym-activity-key-registrations" />{totalRegistrations} new</span>
        </div>
      </div>
      <div className="gym-activity-chart" role="img" aria-label={months.map((month) => `${month.label}: ${month.visits} visits, ${month.registrations} new members`).join("; ")}>
        {months.map((month) => (
          <div className="gym-activity-month" key={month.key}>
            <div className="gym-activity-bars" aria-hidden="true">
              <span className="gym-activity-bar gym-activity-bar-visits" style={{ height: `${Math.max(4, (month.visits / maxVisits) * 72)}px` }} />
              <span className="gym-activity-bar gym-activity-bar-registrations" style={{ height: `${Math.max(4, (month.registrations / maxRegistrations) * 72)}px` }} />
            </div>
            <span className="gym-activity-month-label">{month.label}</span>
          </div>
        ))}
      </div>
      {totalVisits === 0 && totalRegistrations === 0 ? (
        <p className="gym-chart-note">No recent activity yet. Record a visit or add a member to start this trend.</p>
      ) : (
        <p className="gym-chart-note">Based on saved visit dates and member join dates. Each series uses its own scale.</p>
      )}
    </section>
  );
}
