import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type FilterFn,
  type SortingState,
} from "@tanstack/react-table";
import { ChevronLeft, ChevronRight, Dumbbell, Eye, MessageCircle, MessageSquare, Pencil, UserX, SearchX, Plus, Download, UserCheck, Trash2 } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { csvCell, downloadBlob } from "../../lib/csv";
import { getMemberPendingAmount } from "../../lib/analytics";
import { compareRegistrationNumbers, createWhatsAppLink, formatDisplayDate, formatPhone, getDisplayMemberStatus, getDueTone, getMemberActionDueDate, getMemberDueKind, isPlanLessThanOneMonth, formatCurrency, todayISO } from "../../lib/utils";
import type { Member } from "../../types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { SkeletonRow } from "../ui/Skeleton";


interface MemberTableProps {
  members: Member[];
  query: string;
  loading: boolean;
  onView: (memberId: string) => void;
  onEdit: (memberId: string) => void;
  onSms: (memberId: string) => void;
  onSuspend: (memberId: string) => void;
  onDelete: (memberId: string) => void;
  isDbEmpty?: boolean;
  onAddClick?: () => void;
  onClearFilters?: () => void;
}

const columnHelper = createColumnHelper<Member>();

const actionLegend = [
  "View profile",
  "WhatsApp/SMS reminders",
  "Edit details",
  "Suspend or restore member",
] as const;

const memberGlobalFilter: FilterFn<Member> = (row, _columnId, filterValue) => {
  const query = String(filterValue ?? "").trim().toLowerCase();
  if (!query) {
    return true;
  }
  const member = row.original;
  return [member.name, member.phone, member.regNo].some((value) => value.toLowerCase().includes(query));
};

export function MemberTable({
  members,
  query,
  loading,
  onView,
  onEdit,
  onSms,
  onSuspend,
  onDelete,
  isDbEmpty = false,
  onAddClick,
  onClearFilters,
}: MemberTableProps) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "regNo", desc: false }]);
  const [globalFilter, setGlobalFilter] = useState(query);

  const registerOrderedMembers = useMemo(
    () => [...members].sort((a, b) => compareRegistrationNumbers(a.regNo, b.regNo)),
    [members],
  );

  function exportToCsv(): void {
    const headers = [
      "Reg No",
      "Name",
      "Phone",
      "Email",
      "SMS Reminder Consent",
      "WhatsApp Reminder Consent",
      "WhatsApp Receipt Consent",
      "SMS Receipt Consent",
      "Email Receipt Consent",
      "Age",
      "Gender",
      "Join Date",
      "Weight (kg)",
      "Height (cm)",
      "BMI",
      "Goal",
      "Plan Type",
      "Start Date",
      "Plan Renewal Date",
      "Plan Date Type",
      "Fees",
      "Payment Status",
      "Status",
      "Training Type",
      "Address",
      "Partial Paid Amount",
      "Balance Amount"
    ];
    
    const csvRows = [headers.map(csvCell).join(",")];
    const visibleMembers = table.getSortedRowModel().rows.map((row) => row.original);
    
    for (const member of visibleMembers) {
      const row = [
        member.regNo,
        member.name,
        member.phone,
        member.email || "",
        member.smsReminderOptIn ? "Yes" : "No",
        member.whatsappReminderOptIn ? "Yes" : "No",
        member.whatsappReceiptOptIn ? "Yes" : "No",
        member.smsReceiptOptIn ? "Yes" : "No",
        member.emailReceiptOptIn ? "Yes" : "No",
        member.age,
        member.gender,
        member.joinDate,
        member.weightKg,
        member.heightCm,
        member.bmi,
        member.goal,
        member.planType,
        member.membershipStart,
        getMemberActionDueDate(member),
        getMemberDueKind(member),
        member.feesAmount,
        member.paymentStatus,
        member.status,
        member.trainingType || "General",
        member.address || "",
        member.partialPaidAmount ?? 0,
        getMemberPendingAmount(member)
      ];
      csvRows.push(row.map(csvCell).join(","));
    }

    downloadBlob(csvRows.join("\r\n"), "text/csv;charset=utf-8;", `fitness_world_members_${todayISO()}.csv`);
  }

  useEffect(() => {
    setGlobalFilter(query);
  }, [query]);

  const columns = useMemo(
    () => [
      columnHelper.accessor("regNo", {
        header: "Reg No",
        cell: (info) => <span className="font-mono text-[13px] font-bold text-brand-primary">{info.getValue()}</span>,
        sortingFn: (rowA, rowB) => compareRegistrationNumbers(rowA.original.regNo, rowB.original.regNo),
      }),
      columnHelper.accessor("name", {
        header: "Name",
        cell: (info) => {
          const member = info.row.original;
          return (
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 shrink-0 overflow-hidden rounded-full border border-border-default bg-surface-raised flex items-center justify-center">
                {member.avatar ? (
                  <img src={member.avatar} alt={member.name} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                ) : (
                  <span className="text-[12px] font-bold text-text-muted">{member.name.slice(0, 2).toUpperCase()}</span>
                )}
              </div>
              <div className="flex flex-col">
                <span className="font-semibold text-text-primary">{info.getValue()}</span>
                <span className="text-[11px] font-medium text-text-muted mt-0.5">
                  {member.trainingType || "General"} · {member.planType} · <span className="font-bold text-brand-primary">{formatCurrency(member.feesAmount)}</span>
                </span>
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor("phone", {
        header: "Phone",
        cell: (info) => {
          const member = info.row.original;
          return (
            <div className="flex flex-col gap-1">
              <span className="font-mono text-[13px] text-text-secondary">{formatPhone(info.getValue())}</span>
              {member.smsSent3days && (
                <span className="inline-flex max-w-max items-center gap-1 text-[10px] font-bold text-brand-primary bg-brand-primary-light px-1.5 py-0.5 rounded-md uppercase tracking-wider">Reminder sent</span>
              )}
            </div>
          );
        },
      }),
      columnHelper.accessor((member) => getMemberActionDueDate(member), {
        id: "nextDue",
        header: "Renewal Date",
        cell: (info) => {
          const member = info.row.original;
          const tone = getDueTone(member);
          const isShortTerm = isPlanLessThanOneMonth(member);
          return (
            <div className="flex flex-col gap-1 justify-center">
              {isShortTerm ? (
                <span className="font-semibold text-text-muted">N/A</span>
              ) : (
                <>
                  <span className={tone === "expired" ? "font-bold text-status-expired" : tone === "due" ? "font-bold text-status-due" : "font-semibold text-status-active"}>
                    {formatDisplayDate(info.getValue())}
                  </span>
                  <span className="text-[10px] font-bold uppercase tracking-wide text-text-muted leading-none">
                    {getMemberDueKind(member)}
                  </span>
                </>
              )}
            </div>
          );
        },
      }),
      columnHelper.accessor("paymentStatus", {
        header: "Payment",
        cell: (info) => {
          const status = info.getValue();
          const member = info.row.original;
          const openBalance = getMemberPendingAmount(member);
          const tone = status === "Paid" && openBalance === 0 ? "paid" : status === "Pending" ? "pending" : "due";
          return (
            <div className="flex flex-col gap-1.5 items-start justify-center">
              <Badge tone={tone}>
                {status === "Paid" && openBalance > 0 ? "Plan paid" : status}
              </Badge>
              {openBalance > 0 && (
                <span className="text-[11px] font-black text-status-due leading-none pl-1">
                  Open: {formatCurrency(openBalance)}
                </span>
              )}
            </div>
          );
        },
      }),
      columnHelper.accessor("status", {
        header: "Status",
        cell: (info) => {
          const member = info.row.original;
          const displayStatus = getDisplayMemberStatus(member);

          return (
            <Badge tone={displayStatus === "Active" ? "active" : displayStatus === "Expired" ? "expired" : "neutral"}>
              {displayStatus}
            </Badge>
          );
        },
      }),
      columnHelper.display({
        id: "actions",
        header: "Actions",
        cell: (info) => {
          const member = info.row.original;
          const isShortTerm = isPlanLessThanOneMonth(member);
          return (
            <div className="flex items-center gap-1.5">
              <button
                className="focus-ring flex h-9 items-center gap-1.5 rounded-lg border border-indigo-100 bg-indigo-50/50 px-2.5 text-[12px] font-bold text-indigo-700 transition hover:bg-indigo-600 hover:text-white"
                onClick={() => onView(member.id)}
                title="View full member profile"
                aria-label={`View full profile for ${member.name}`}

              >
                <Eye size={14} />
                <span>View</span>
              </button>
              {member.status !== "Deleted" && <details className="group/details min-w-0">
              <summary className="focus-ring flex min-h-9 cursor-pointer list-none items-center rounded-lg border border-border-default px-2.5 text-[12px] font-bold text-text-secondary">More</summary>
              <div className="mt-1 flex items-center gap-1.5">
              {!isShortTerm && (
                <>
                  <button
                    className="focus-ring flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-100 bg-emerald-50/50 text-emerald-700 transition hover:bg-emerald-600 hover:text-white"
                    onClick={() => onSms(member.id)}
                    title="Send WhatsApp/SMS renewal reminder"
                    aria-label={`Send WhatsApp/SMS renewal reminder to ${member.name}`}

                  >
                    <MessageCircle size={15} />
                  </button>
                </>
              )}
              <button
                className="focus-ring flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-slate-55 text-slate-700 transition hover:bg-slate-600 hover:text-white"
                onClick={() => onEdit(member.id)}
                title="Edit member details"
                aria-label={`Edit member details for ${member.name}`}

              >
                <Pencil size={15} />
              </button>
              {member.status === "Suspended" ? (
                <button
                  className="focus-ring flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-100 bg-emerald-50/50 text-emerald-700 transition hover:bg-emerald-600 hover:text-white"
                  onClick={() => onSuspend(member.id)}
                  title="Unsuspend member access"
                  aria-label={`Unsuspend member access for ${member.name}`}

                >
                  <UserCheck size={15} />
                </button>
              ) : (
                <button
                  className="focus-ring flex h-9 w-9 items-center justify-center rounded-lg border border-rose-100 bg-rose-50/50 text-rose-700 transition hover:bg-rose-600 hover:text-white"
                  onClick={() => onSuspend(member.id)}
                  title="Suspend member access"
                  aria-label={`Suspend member access for ${member.name}`}

                >
                  <UserX size={15} />
                </button>
              )}
              <button
                className="focus-ring flex h-9 w-9 items-center justify-center rounded-lg border border-red-100 bg-red-50/50 text-red-700 transition hover:bg-red-600 hover:text-white"
                onClick={() => onDelete(member.id)}
                title="Delete member"
                aria-label={`Delete member ${member.name}`}

              >
                <Trash2 size={15} />
              </button>
              </div></details>}
            </div>
          );
        },
      }),
    ],
    [onEdit, onSms, onSuspend, onDelete, onView],
  );

  const table = useReactTable({
    data: registerOrderedMembers,
    columns,
    state: {
      globalFilter,
      sorting,
    },
    filterFns: {
      memberGlobalFilter,
    },
    globalFilterFn: memberGlobalFilter,
    onSortingChange: setSorting,
    initialState: {
      pagination: { pageIndex: 0, pageSize: 12 },
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  if (loading) {
    return (
      <section className="grid gap-3">
        <SkeletonRow />
        <SkeletonRow />
        <SkeletonRow />
      </section>
    );
  }

  const rows = table.getRowModel().rows;
  const matchingCount = table.getFilteredRowModel().rows.length;
  const pageIndex = table.getState().pagination.pageIndex;
  const pageSize = table.getState().pagination.pageSize;
  const pageCount = Math.max(1, table.getPageCount());
  const firstVisible = matchingCount === 0 ? 0 : pageIndex * pageSize + 1;
  const lastVisible = Math.min((pageIndex + 1) * pageSize, matchingCount);

  return (
    <motion.section
      id="member-register"
      className="studio-card overflow-hidden rounded-[var(--radius-card)]"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, delay: 0.4 }}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-default bg-brand-white px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3 lg:px-5 lg:py-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-wider text-brand-primary sm:text-[12px]">Member Register</p>
          <h2 className="text-[18px] font-black text-text-primary sm:text-[20px] lg:text-[24px]">Fitness World Members</h2>
          <p className="mt-1 hidden max-w-[680px] text-[11px] font-bold uppercase tracking-wide text-text-muted lg:block">
            Actions: {actionLegend.join(" · ")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="rounded-full bg-surface-overlay px-2.5 py-1 text-[13px] font-bold text-text-secondary sm:px-3 sm:py-1.5 sm:text-[14px]">{matchingCount} matches</div>
          <Button variant="secondary" className="!h-9 !min-h-0 !px-3 !py-1 text-[13px] font-bold shadow-sm" onClick={exportToCsv} title="Export CSV" aria-label="Export CSV">
            <Download size={14} />
            <span>Export</span>
          </Button>
        </div>
      </header>

      {rows.length === 0 ? (
        isDbEmpty ? (
          <div className="flex flex-col items-center justify-center p-8 text-center sm:p-12 lg:p-16 border-t border-border-default bg-brand-white/80 backdrop-blur-sm shadow-[0_12px_40px_rgba(26,26,46,0.04)]">
            <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-brand-primary-light text-brand-primary shadow-[0_12px_24px_rgba(232,23,93,0.12)]">
              <Dumbbell size={32} strokeWidth={1.8} />
              <span className="absolute -bottom-1 -right-1 grid h-8 w-8 place-items-center rounded-full border-4 border-white bg-brand-primary text-white"><Plus size={16} /></span>
            </div>
            <h2 className="mt-6 text-[22px] font-black text-text-primary sm:text-[24px]">Let’s get your floor moving</h2>
            <p className="mt-2.5 max-w-md text-[14px] font-semibold text-text-secondary leading-relaxed sm:text-[15px]">
              Add your first member to keep their plan, fees, and visits together. You can update their details any time.
            </p>
            {onAddClick && (
              <Button className="mt-6 px-6 py-2.5 bg-gradient-to-r from-brand-primary to-[#F0447D] shadow-[0_10px_24px_rgba(232,23,93,0.24)] hover:shadow-[0_12px_28px_rgba(232,23,93,0.3)] hover:-translate-y-0.5 transition-all" onClick={onAddClick}>
                <Plus size={18} />
                Add First Member
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center p-8 text-center sm:p-12 border-t border-border-default bg-brand-white/80 backdrop-blur-sm">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 text-slate-400">
              <SearchX size={28} />
            </div>
            <h2 className="mt-6 text-[20px] font-black text-text-primary sm:text-[22px]">No members found</h2>
            <p className="mt-2 max-w-sm text-[14px] font-semibold text-text-secondary sm:text-[15px]">
              No members match your current search query or active filter selections.
            </p>
            {onClearFilters && (
              <Button className="mt-6" variant="secondary" onClick={onClearFilters}>
                Clear All Filters
              </Button>
            )}
          </div>
        )
      ) : (
        <>
          {/* A compact register keeps names, renewal and balance scannable on phones. */}
          <div className="divide-y divide-border-default bg-brand-white lg:hidden">
        {rows.map((row) => {
          const member = row.original;
          const dueTone = getDueTone(member);
          const nextDueDate = getMemberActionDueDate(member);
          const nextDueKind = getMemberDueKind(member);
          const isShortTerm = isPlanLessThanOneMonth(member);
          return (
            <article
              key={row.id}
              className="min-w-0 border-l-[3px] border-l-transparent px-3 py-2.5 transition-colors hover:bg-surface-raised focus-within:bg-surface-raised"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-brand-primary-light">
                  {member.avatar ? (
                    <img src={member.avatar} alt={member.name} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                  ) : (
                    <span className="text-[12px] font-bold text-text-muted">{member.name.slice(0, 2).toUpperCase()}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <h3 className="min-w-0 flex-1 truncate text-[14px] font-bold text-text-primary">{member.name}</h3>
                    {(() => {
                      const displayStatus = getDisplayMemberStatus(member);
                      return (
                        <Badge tone={displayStatus === "Active" ? "active" : displayStatus === "Expired" ? "expired" : "neutral"}>
                          {displayStatus}
                        </Badge>
                      );
                    })()}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-text-secondary"><span className="font-mono font-semibold text-brand-primary">{member.regNo}</span> · {member.planType} · {formatPhone(member.phone)}</p>
                </div>
                <button
                  className="focus-ring grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-brand-dark text-white"
                  onClick={() => onView(member.id)}
                  title="View full member profile"
                  aria-label={`View full profile for ${member.name}`}
                ><Eye size={16} /></button>
              </div>
              <div className="mt-1.5 flex min-w-0 items-center gap-2 pl-[50px] text-[11px]">
                <span className={`truncate font-semibold ${dueTone === "expired" ? "text-status-expired" : dueTone === "due" ? "text-status-due" : "text-text-secondary"}`}>
                  {isShortTerm ? "Short plan" : `${nextDueKind} ${formatDisplayDate(nextDueDate)}`}
                </span>
                <span className="text-border-default">·</span>
                <span className={`shrink-0 font-bold tabular-nums ${getMemberPendingAmount(member) > 0 ? "text-status-due" : "text-status-active"}`}>
                  {getMemberPendingAmount(member) > 0 ? `${formatCurrency(getMemberPendingAmount(member))} due` : "No fee due"}
                </span>
              </div>
              {member.status !== "Deleted" && <details className="group mt-1 pl-[50px] text-[11px]">
                <summary className="focus-ring w-fit cursor-pointer list-none font-semibold text-brand-primary">Actions <span className="inline-block transition-transform group-open:rotate-180">⌄</span></summary>
                <div className="mt-2 flex flex-wrap items-center gap-2 pb-1">
                {!isShortTerm && (
                  <>
                    <button
                      className="focus-ring flex h-11 w-11 items-center justify-center rounded-lg border border-emerald-100 bg-emerald-50/50 text-emerald-700 transition"
                      onClick={() => onSms(member.id)}
                      title="Send WhatsApp/SMS renewal reminder"
                      aria-label={`Send WhatsApp/SMS renewal reminder to ${member.name}`}

                    >
                      <MessageCircle size={14} />
                    </button>
                  </>
                )}
                <button
                  className="focus-ring flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 transition"
                  onClick={() => onEdit(member.id)}
                  title="Edit member details"
                  aria-label={`Edit member details for ${member.name}`}

                >
                  <Pencil size={14} />
                </button>
                {member.status === "Suspended" ? (
                  <button
                    className="focus-ring flex h-11 w-11 items-center justify-center rounded-lg border border-emerald-100 bg-emerald-50/50 text-emerald-700 transition"
                    onClick={() => onSuspend(member.id)}
                    title="Unsuspend member access"
                    aria-label={`Unsuspend member access for ${member.name}`}

                  >
                    <UserCheck size={14} />
                  </button>
                ) : (
                  <button
                    className="focus-ring flex h-11 w-11 items-center justify-center rounded-lg border border-rose-100 bg-rose-50/50 text-rose-700 transition"
                    onClick={() => onSuspend(member.id)}
                    title="Suspend member access"
                    aria-label={`Suspend member access for ${member.name}`}

                  >
                    <UserX size={14} />
                  </button>
                )}
                <button
                  className="focus-ring flex h-11 w-11 items-center justify-center rounded-lg border border-red-100 bg-red-50 text-red-700 transition hover:bg-red-600 hover:text-white"
                  onClick={() => onDelete(member.id)}
                  title="Delete member"
                  aria-label={`Delete member ${member.name}`}

                >
                  <Trash2 size={14} />
                </button>
                </div>
              </details>}
            </article>
          );
        })}
      </div>

      {/* Desktop Table View */}
      <div className="scrollbar-soft hidden overflow-x-auto lg:block">
        <table className="w-full min-w-[920px] border-collapse text-left">
          <thead className="bg-surface-overlay">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th key={header.id} className="border-b border-border-default px-4 py-3.5 text-[12px] font-bold uppercase tracking-wider text-text-muted">
                    {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="zebra-row group border-b border-border-default last:border-0">
                {row.getVisibleCells().map((cell, index) => (
                  <td key={cell.id} className="px-3 py-2.5 text-[13px] xl:px-4">
                    <div className={index === 0 ? "relative" : undefined}>
                      {index === 0 ? <span className="absolute -left-4 top-1/2 h-8 w-[3px] -translate-y-1/2 rounded-r bg-gradient-to-b from-brand-primary to-[#F0447D] opacity-0 transition-opacity group-hover:opacity-100" /> : null}
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border-default bg-brand-white px-3 py-3 sm:px-4 lg:px-5">
        <p className="text-[12px] font-semibold text-text-secondary sm:text-[13px]">
          Showing {firstVisible}–{lastVisible} of {matchingCount} members
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-[12px] font-semibold text-text-secondary">
            Rows
            <select
              aria-label="Members per page"
              value={pageSize}
              onChange={(event) => table.setPageSize(Number(event.target.value))}
              className="studio-select h-9 rounded-lg px-2 text-[12px] font-bold"
            >
              {[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <Button variant="secondary" className="!min-h-9 !px-2.5 !py-1 text-[12px]" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()} aria-label="Previous member page">
            <ChevronLeft size={15} />
            <span className="hidden sm:inline">Previous</span>
          </Button>
          <span aria-live="polite" className="min-w-20 text-center text-[12px] font-bold text-text-secondary">
            Page {pageIndex + 1} of {pageCount}
          </span>
          <Button variant="secondary" className="!min-h-9 !px-2.5 !py-1 text-[12px]" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()} aria-label="Next member page">
            <span className="hidden sm:inline">Next</span>
            <ChevronRight size={15} />
          </Button>
        </div>
      </footer>
        </>
      )}
    </motion.section>
  );
}
