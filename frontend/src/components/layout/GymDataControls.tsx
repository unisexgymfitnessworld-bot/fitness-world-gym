import { useState } from "react";
import { FileUp } from "lucide-react";
import { api } from "../../lib/api";
import { Button } from "../ui/Button";

export function GymDataControls() {
  const [digest, setDigest] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [backup, setBackup] = useState<Record<string, unknown> | null>(null);
  const [restoreText, setRestoreText] = useState("");
  const [restoreNotice, setRestoreNotice] = useState("");
  const [filename, setFilename] = useState("");
  async function exportData() {
    setBusy(true); setError(""); setDigest(""); setSaved(false);
    try {
      const backup = await api.exportGymData();
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup.data, null, 2)], {type:"application/json"}));
      const link = document.createElement("a"); link.href = url; link.download = `fitness-world-backup-${new Date().toISOString().slice(0,10)}.json`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000); setDigest(backup.digest);
    } catch (e) { setError(e instanceof Error ? e.message : "Export failed"); }
    finally { setBusy(false); }
  }
  async function resetData() {
    setBusy(true); setError("");
    try { await api.resetGymData(digest, confirmation); window.location.reload(); }
    catch (e) { setError(e instanceof Error ? e.message : "Reset failed. Export again if your records changed."); }
    finally { setBusy(false); }
  }
  async function readBackup(file?: File) {
    setBackup(null); setRestoreText(""); setRestoreNotice(""); setError("");
    setFilename(file?.name ?? "");
    if (!file) return;
    try {
      if (file.size > 5_000_000) throw new Error("Backup must be smaller than 5 MB.");
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray((parsed as Record<string, unknown>).members))
        throw new Error("Choose a Fitness World gym JSON backup.");
      setBackup(parsed as Record<string, unknown>);
    } catch (e) { setError(e instanceof Error ? e.message : "Invalid backup."); }
  }
  async function restoreData() {
    if (!backup || restoreText !== "RESTORE GYM DATA") return;
    setBusy(true); setError("");
    try {
      const counts = await api.restoreGymData(backup, restoreText);
      setRestoreNotice(`Restored ${counts.members ?? 0} members and ${counts.payment_receipts ?? 0} receipts. Message queues were not replayed.`);
      setBackup(null); setRestoreText(""); setFilename("");
    } catch (e) { setError(e instanceof Error ? e.message : "Restore failed. The workspace must be empty and the backup must belong to this gym."); }
    finally { setBusy(false); }
  }
  return <section className="grid gap-3 rounded-xl border border-red-200 bg-red-50/50 p-4">
    <h3 className="font-bold">Export or start fresh</h3>
    <p className="text-sm text-text-secondary">Download a backup before permanently deleting this gym’s members, attendance, payments, receipts, message history and reports. All linked trainers share this data. Accounts and WhatsApp connection settings stay available.</p>
    <Button variant="secondary" disabled={busy} onClick={exportData}>{busy ? "Please wait…" : "Download gym backup"}</Button>
    {digest && <>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} />I saved and checked the backup download.</label>
      <label className="grid gap-1 text-sm font-semibold">Type DELETE GYM DATA to permanently clear this gym
        <input className="min-w-0 rounded-lg border p-3" value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="off" />
      </label>
      <Button disabled={busy || !saved || confirmation !== "DELETE GYM DATA"} onClick={resetData}>Permanently delete gym data</Button>
    </>}
    <div className="grid gap-3 border-t border-red-200 pt-3">
      <h3 className="font-bold">Restore gym records</h3>
      <p className="text-sm text-text-secondary">Restore members, attendance, receipts, renewals and closure dates into an empty workspace from this gym’s JSON backup. Message queues and credentials are not restored.</p>
      <div className="gym-backup-picker">
        <FileUp size={23} aria-hidden="true" />
        <div className="min-w-0">
          <label htmlFor="gym-backup-file" className="block text-sm font-bold">Choose gym backup (.json)</label>
          <p className="text-xs text-text-secondary">{filename || "Select a Fitness World backup from your device · up to 5 MB"}</p>
        </div>
        <input id="gym-backup-file" type="file" accept=".json,application/json" disabled={busy}
          onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; void readBackup(file); }} />
      </div>
      {backup && <>
        <p className="text-sm">Ready to restore {(backup.members as unknown[]).length} member records.</p>
        <label className="grid gap-1 text-sm font-semibold">Type RESTORE GYM DATA
          <input className="rounded-lg border p-2" value={restoreText} onChange={e => setRestoreText(e.target.value)} autoComplete="off" />
        </label>
        <Button disabled={busy || restoreText !== "RESTORE GYM DATA"} onClick={() => void restoreData()}>Restore records</Button>
      </>}
      {restoreNotice && <p role="status" className="text-sm text-status-active">{restoreNotice}</p>}
    </div>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
