import { useState } from "react";
import { downloadMemberImportTemplate, readMemberSpreadsheet, type ImportedMemberRow, type MemberSheetResult } from "../../lib/memberImport";
import type { Member, MemberInput, PaymentReceiptInput } from "../../types";
import { Button } from "../ui/Button";

interface Props {
  members: Member[];
  onImport: (input: MemberInput, requestId: string) => Promise<Member>;
  onImportPayment?: (memberId: string, input: PaymentReceiptInput) => Promise<unknown>;
}

export function MemberImport({ members, onImport, onImportPayment }: Props) {
  const [rows, setRows] = useState<ImportedMemberRow[]>([]);
  const [issues, setIssues] = useState<MemberSheetResult["issues"]>([]);
  const [skippedDuplicates, setSkippedDuplicates] = useState(0);
  const [rowsNeedingPaymentDate, setRowsNeedingPaymentDate] = useState(0);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [working, setWorking] = useState(false);
  const [sourceName, setSourceName] = useState("");

  async function readFile(file: File | undefined) {
    setRows([]); setIssues([]); setSkippedDuplicates(0); setRowsNeedingPaymentDate(0);
    setError(""); setProgress(""); setSourceName(file?.name ?? "");
    if (!file) return;
    if (file.size > 10_000_000) { setError("Choose a file smaller than 10 MB."); return; }
    try {
      let result: MemberSheetResult;
      result = await readMemberSpreadsheet(file, members);
      setRows(result.rows);
      setIssues(result.issues);
      setSkippedDuplicates(result.skippedDuplicates);
      setRowsNeedingPaymentDate(result.rowsNeedingPaymentDate);
      setProgress(`${result.rows.length} ready to review${result.skippedDuplicates ? ` · ${result.skippedDuplicates} duplicate${result.skippedDuplicates === 1 ? "" : "s"} skipped` : ""}.`);
      if (!result.rows.length && result.issues.length) setError("No rows are ready yet. Fix the listed spreadsheet rows and choose the file again.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to read this file.");
    }
  }

  async function save() {
    if (!rows.length || working) return;
    setWorking(true); setError(""); setProgress("Adding member profiles…");
    try {
      const savedMembers: Array<Member | undefined> = Array(rows.length);
      const failedRows: number[] = [];
      let cursor = 0;
      async function importWorker(): Promise<void> {
        while (true) {
          const index = cursor++;
          if (index >= rows.length) return;
          const row = rows[index];
          if (!row) continue;
          setProgress("Adding member " + (index + 1) + " of " + rows.length + "…");
          try {
            savedMembers[index] = await onImport(row.input, row.requestId);
          } catch {
            failedRows.push(row.sourceRow);
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(5, rows.length) }, () => importWorker()));
      if (failedRows.length) throw new Error(failedRows.length + " member row" + (failedRows.length === 1 ? " could" : "s could") + " not be confirmed. Retry this import to check them again.");
      const confirmedMembers = savedMembers as Member[];
      let receiptsSaved = 0;
      const receiptFailures: number[] = [];
      for (const [index, row] of rows.entries()) {
        if (!row.paidAmount || !row.paidOn) continue;
        const member = confirmedMembers[index];
        if (!member || !onImportPayment) { receiptFailures.push(index); continue; }
        setProgress(`Saving payment history ${receiptsSaved + 1} of the imported payment records…`);
        try {
          await onImportPayment(member.id, {
            paidOn: row.paidOn,
            amount: row.paidAmount,
            method: row.paymentMethod,
            note: `Imported from ${sourceName || "spreadsheet"}`.slice(0, 180),
            idempotencyKey: row.paymentRequestId,
          });
          receiptsSaved += 1;
        } catch {
          receiptFailures.push(index);
        }
      }
      setRows(rows.filter((_, index) => receiptFailures.includes(index)));
      const receiptResult = receiptFailures.length ? ` ${receiptFailures.length} payment record${receiptFailures.length === 1 ? " needs" : "s need"} review in the member profiles.` : "";
      const dateResult = rowsNeedingPaymentDate ? ` ${rowsNeedingPaymentDate} paid balance${rowsNeedingPaymentDate === 1 ? " has" : "s have"} no payment date, so it was left pending.` : "";
      setProgress(`Added ${confirmedMembers.length} member profiles${receiptsSaved ? ` and ${receiptsSaved} dated payment${receiptsSaved === 1 ? "" : "s"}` : ""}.${dateResult}${receiptResult}`);
      if (receiptFailures.length) setError(receiptFailures.length + " payment record" + (receiptFailures.length === 1 ? " needs" : "s need") + " retry. The member profile is saved, so retrying this step will not add another member.");
      else setRowsNeedingPaymentDate(0);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The import did not finish. Check the member register before retrying.");
      setProgress("");
    } finally {
      setWorking(false);
    }
  }

  async function downloadTemplate() {
    setWorking(true); setError("");
    try { await downloadMemberImportTemplate(); setProgress("The Excel template is ready. Fill one member per row, then import it here."); }
    catch { setError("The template could not be created. Please try again."); }
    finally { setWorking(false); }
  }

  return (
    <section className="grid gap-3 rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-4" aria-labelledby="member-import-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id="member-import-title" className="text-[14px] font-bold text-text-primary">Bring in your member sheet</h3>
          <p className="mt-1 text-[12px] leading-5 text-text-secondary">Import a Google Sheets CSV or Excel file, one member per row. Duplicate phone and name pairs are skipped. A payment is added to history only when its amount and real payment date are included.</p>
        </div>
        <Button type="button" variant="secondary" className="!h-9 !min-h-0 !px-3 text-[12px]" disabled={working} onClick={() => void downloadTemplate()}>Get Excel template</Button>
      </div>
      <details className="rounded-lg border border-border-default bg-white px-3 py-2 text-[12px] text-text-secondary">
        <summary className="cursor-pointer font-bold text-text-primary">See the sheet columns</summary>
        <p className="mt-2 leading-5"><strong>Required:</strong> Name, Phone, Age, Gender, Weight (kg), Height (cm), Goal, Plan Type, Membership Start, Plan Renewal Date, and Fees Amount. Join Date can be left blank; the membership start date is used.</p>
        <p className="mt-1 leading-5"><strong>Optional:</strong> Email, Goal Other, Health Problem, Special Instruction, Payment Status, Amount Paid, Balance Amount, Payment Date, Payment Method, Training Type, and Address. A paid amount without a valid payment date is not added to receipt history.</p>
        <p className="mt-1 leading-5">For attendance, receipt history, renewal history, and gym closure dates, use <strong>Settings → Restore gym records</strong> with a GymOS backup.</p>
      </details>
      <label className="grid gap-1.5 text-[12px] font-bold text-text-secondary">
        Member file
        <input type="file" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv" aria-label="Choose a Google Sheets CSV or Excel member sheet" disabled={working} onChange={event => void readFile(event.target.files?.[0])} className="w-full rounded-lg border border-border-default bg-white px-3 py-2 text-[13px] file:mr-3 file:rounded-md file:border-0 file:bg-brand-primary-light file:px-3 file:py-1.5 file:font-bold file:text-brand-primary" />
      </label>
      {sourceName && <p className="text-[12px] font-semibold text-text-secondary">Reviewing {sourceName}</p>}
      {progress && <p role="status" className="rounded-lg border border-border-default bg-white px-3 py-2 text-[12px] text-text-secondary">{progress}</p>}
      {rowsNeedingPaymentDate > 0 && rows.length > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] leading-5 text-amber-900">A payment date is needed to rebuild a receipt. Rows without one stay pending, so monthly collections won’t be falsely dated to today.</p>}
      {skippedDuplicates > 0 && <p className="text-[12px] text-text-secondary">Existing or repeated name and phone pairs are skipped.</p>}
      {issues.length > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900"><p className="font-bold">{issues.length} row{issues.length === 1 ? " needs" : "s need"} a correction</p><ul className="mt-1 grid gap-1">{issues.slice(0, 5).map(issue => <li key={`${issue.row}-${issue.message}`}>Row {issue.row}: {issue.message}</li>)}</ul>{issues.length > 5 && <p className="mt-1">Plus {issues.length - 5} more rows.</p>}</div>}
      {error && <p role="alert" className="text-[12px] text-red-700">{error}</p>}
      {rows.length > 0 && <div className="overflow-hidden rounded-lg border border-border-default bg-white"><div className="flex items-center justify-between gap-2 border-b border-border-default px-3 py-2"><span className="text-[12px] font-bold text-text-primary">Ready to import</span><span className="text-[11px] font-semibold text-text-secondary">{rows.length} row{rows.length === 1 ? "" : "s"}</span></div><ul className="divide-y divide-border-default">{rows.slice(0, 3).map(row => <li key={row.requestId} className="flex items-center justify-between gap-3 px-3 py-2 text-[12px]"><span className="min-w-0 truncate font-bold text-text-primary">{row.input.name}</span><span className="shrink-0 text-text-secondary">{row.input.phone} · {row.input.planType}</span></li>)}</ul>{rows.length > 3 && <p className="px-3 py-2 text-[11px] text-text-secondary">and {rows.length - 3} more…</p>}</div>}
      {rows.length > 0 && <Button type="button" className="!h-10 !min-h-10 w-fit !px-4 text-[13px]" disabled={working} onClick={() => void save()}>{working ? "Importing…" : `Import ${rows.length} profiles`}</Button>}
    </section>
  );
}
