import { useState } from "react";
import { Eye, MessageCircle } from "lucide-react";
import type { FollowUpItem, FollowUpKind } from "../../lib/followUps";
import type { MessageTemplateId } from "../../lib/messageTemplates";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";

interface FollowUpQueueProps {
  items: FollowUpItem[];
  onView: (memberId: string) => void;
  onMessage: (memberId: string, template: MessageTemplateId) => void;
  onOpenMembers: () => void;
}

type Filter = "priority" | "balances" | "renewals" | "expired" | "checkins" | "all";
const pageSize = 6;
const filters: { id: Filter; label: string; kinds: FollowUpKind[] }[] = [
  { id: "priority", label: "Priority", kinds: ["payment", "partial", "renewal", "inactive"] },
  { id: "balances", label: "Balances", kinds: ["payment", "partial"] },
  { id: "renewals", label: "Renewals", kinds: ["renewal"] },
  { id: "expired", label: "Expired plans", kinds: ["expired"] },
  { id: "checkins", label: "Check-ins", kinds: ["inactive"] },
  { id: "all", label: "All", kinds: ["payment", "partial", "renewal", "expired", "inactive"] },
];

export function FollowUpQueue({ items, onView, onMessage, onOpenMembers }: FollowUpQueueProps) {
  const [filter, setFilter] = useState<Filter>("priority");
  const [page, setPage] = useState(0);
  const selectedKinds = filters.find((entry) => entry.id === filter)?.kinds ?? filters[0]!.kinds;
  const matching = items.filter((item) => selectedKinds.includes(item.kind));
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const visible = matching.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

  return (
    <section className="studio-card min-w-0 rounded-[var(--radius-panel)] p-3 sm:p-5 lg:p-6" aria-label="Member follow-ups">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-brand-primary">Follow-ups</p>
          <h2 className="mt-1 text-[20px] font-black text-text-primary sm:text-[22px]">Needs your attention</h2>
          <p className="mt-1 text-[13px] text-text-secondary">Balances, renewals, check-ins and expired plans.</p>
        </div>
        <Badge tone={items.length ? "due" : "paid"}>{items.length} {items.length === 1 ? "action" : "actions"}</Badge>
      </header>
      <div className="mb-4 flex flex-wrap gap-2" aria-label="Filter follow-ups">
        {filters.map((entry) => (
          <button key={entry.id} type="button" aria-pressed={filter === entry.id} onClick={() => { setFilter(entry.id); setPage(0); }}
            className={`focus-ring min-h-10 rounded-lg border px-3 text-[12px] font-semibold transition-colors ${filter === entry.id ? "border-brand-primary bg-brand-primary text-white" : "border-border-default bg-white text-text-secondary hover:bg-surface-raised"}`}>
            {entry.label} <span className="ml-1 tabular-nums">{items.filter((item) => entry.kinds.includes(item.kind)).length}</span>
          </button>
        ))}
      </div>
      {visible.length ? (
        <div className="grid min-w-0 gap-1.5" aria-live="polite">
          {visible.map((item) => (
            <article key={item.id} className="flex min-w-0 items-center gap-2 rounded-xl border border-border-default bg-white px-2.5 py-2 sm:gap-4 sm:px-3">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-x-2">
                  <span className="truncate text-[14px] font-bold text-text-primary">{item.member.name}</span>
                  <span className="hidden shrink-0 font-mono text-[11px] text-text-muted sm:inline">{item.member.regNo}</span>
                  <Badge tone={item.kind === "expired" ? "expired" : item.kind === "renewal" || item.kind === "partial" ? "due" : "pending"}>{item.badge}</Badge>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-text-secondary sm:text-[12px]" title={`${item.title}. ${item.detail}`}>
                  <span className="font-semibold text-text-primary">{item.title}</span> · {item.detail}
                </p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <Button variant="secondary" className="!min-h-9 !w-9 !px-0 !py-0 text-[12px] sm:!w-auto sm:!px-3" onClick={() => onView(item.member.id)} aria-label={`View ${item.member.name} profile`}><Eye size={15} /><span className="hidden sm:inline">View</span></Button>
                <Button className="!min-h-9 !w-9 !px-0 !py-0 text-[12px] sm:!w-auto sm:!px-3" onClick={() => onMessage(item.member.id, item.template)} aria-label={`Message ${item.member.name}`}><MessageCircle size={15} /><span className="hidden sm:inline">Message</span></Button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="rounded-[var(--radius-card)] border border-dashed border-border-default bg-surface-raised p-5 text-center text-[13px] text-text-secondary">
          No follow-ups in this view. <Button variant="secondary" className="ml-2" onClick={onOpenMembers}>Review members</Button>
        </div>
      )}
      {pages > 1 && (
        <nav className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12px] text-text-secondary" aria-label="Follow-up pages">
          <span>Showing {currentPage * pageSize + 1}–{Math.min((currentPage + 1) * pageSize, matching.length)} of {matching.length}</span>
          <div className="flex gap-2">
            <Button variant="secondary" className="!min-h-9 !px-3" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button>
            <Button variant="secondary" className="!min-h-9 !px-3" disabled={currentPage >= pages - 1} onClick={() => setPage(currentPage + 1)}>Next</Button>
          </div>
        </nav>
      )}
    </section>
  );
}
