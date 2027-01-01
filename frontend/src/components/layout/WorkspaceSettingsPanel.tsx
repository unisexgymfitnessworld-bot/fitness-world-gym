import { GymDataControls } from "./GymDataControls";
import { useEffect, useState } from "react";
import { CheckCircle2, UsersRound } from "lucide-react";
import { api } from "../../lib/api";
import { Button } from "../ui/Button";

type Workspace = Awaited<ReturnType<typeof api.workspaceSettings>>;
type Channel = Parameters<typeof api.setGymReminderPause>[0];

export function WorkspaceSettingsPanel({ email, view }: { email: string; view: "access" | "reminders" }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState<Channel | null>(null);

  useEffect(() => {
    let mounted = true;
    void api.workspaceSettings().then(settings => {
      if (mounted) setWorkspace(settings);
    }).catch((reason: unknown) => {
      if (mounted) setError(reason instanceof Error ? reason.message : "Gym settings couldn’t load.");
    });
    return () => { mounted = false; };
  }, [attempt]);

  async function changePause(channel: Channel, paused: boolean) {
    if (saving) return;
    setSaving(channel);
    setError("");
    setNotice("");
    try {
      setWorkspace(await api.setGymReminderPause(channel, paused));
      setNotice(`${channel === "sms" ? "SMS" : "WhatsApp"} member reminders ${paused ? "paused" : "resumed"} for this gym.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The reminder setting couldn’t be saved.");
    } finally {
      setSaving(null);
    }
  }

  return (
    <section className="grid gap-3 rounded-xl border border-border-default bg-surface-raised p-4 sm:p-5" aria-busy={saving !== null}>
      <div className="flex items-center gap-2">
        <UsersRound size={17} className="text-brand-primary" />
        <h3 className="font-black text-text-primary">{view === "access" ? "Shared gym access" : "Gym reminder controls"}</h3>
      </div>
      {error && <p role="alert" className="text-sm text-status-expired">{error}</p>}
      {notice && <p role="status" className="text-sm text-status-active">{notice}</p>}
      {!workspace && (error ? (
        <Button variant="secondary" onClick={() => { setError(""); setAttempt(count => count + 1); }}>Try again</Button>
      ) : <p role="status" className="animate-pulse text-sm text-text-secondary">Loading your gym settings…</p>)}
      {workspace && !workspace.linked && <p className="text-sm text-text-secondary">This login hasn’t joined the shared gym. Ask the developer to link it to access the shared records and settings.</p>}
      {workspace?.linked && view === "access" && (
        <>
          <p className="text-sm text-text-secondary">Linked trainers share member profiles, attendance, payments, receipts, reminders, and gym settings.</p>
          <ul className="grid gap-2" aria-label="Linked trainers">
            {workspace.trainerEmails.map(trainerEmail => (
              <li key={trainerEmail} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border-default bg-brand-white p-3 text-sm">
                <CheckCircle2 size={15} className="shrink-0 text-status-active" />
                <span className="break-all font-semibold">{trainerEmail}</span>
                {email.toLowerCase() === trainerEmail && <span className="text-text-muted">You{workspace.primary ? " · primary" : ""}</span>}
              </li>
            ))}
          </ul>
          <p className="text-sm text-text-secondary">The developer manages account roles. SMSGate credentials can be managed in reminder settings.</p>
          <GymDataControls />
        </>
      )}
      {workspace?.linked && workspace.channelSettings && view === "reminders" && (
        <>
          <p className="text-sm text-text-secondary">Changes apply to scheduled member reminders for all linked trainers. Member consent still applies.</p>
          {(["whatsapp", "sms"] as const).map(channel => {
            const setting = workspace.channelSettings?.[channel];
            if (!setting) return null;
            const label = channel === "sms" ? "SMS" : "WhatsApp";
            return <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-default bg-brand-white p-3" key={channel}>
              <div>
                <p className="font-bold">{label} scheduled reminders</p>
                <p className="text-sm text-text-secondary">{setting.paused ? "Paused for this gym" : setting.providerReady ? "On for members who opted in" : "Provider is unavailable or paused"}</p>
              </div>
              <Button variant="secondary" aria-label={setting.paused ? `Resume ${label} member reminders` : `Pause ${label} member reminders`}
                disabled={saving !== null || (setting.paused && !setting.providerReady)} onClick={() => void changePause(channel, !setting.paused)}>
                {saving === channel ? "Saving…" : setting.paused ? "Resume" : "Pause"}
              </Button>
            </div>;
          })}
          <SmsGateSettings />
          <p className="text-sm text-text-secondary">Payment receipts: WhatsApp PDF {workspace.whatsappReceiptsConfigured ? "ready" : "paused or unavailable"}. A receipt is sent only when the member has agreed to WhatsApp receipts.</p>
        </>
      )}
    </section>
  );
}

function SmsGateSettings() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let active = true;
    void api.smsGateSettings().then(result => { if (active) setConfigured(result.configured); })
      .catch(() => { if (active) setMessage("SMSGate settings could not be loaded."); });
    return () => { active = false; };
  }, []);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setMessage("");
    try {
      const result = await api.saveSmsGate({ username: username.trim(), password, deviceId: deviceId.trim() });
      setConfigured(result.configured); setPassword(""); setUsername(""); setDeviceId(""); setEditing(false);
      setMessage("SMSGate credentials saved securely. Delivery depends on the device being online.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save SMSGate."); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!window.confirm("Remove this gym’s SMSGate credentials? The system provider may be used instead.")) return;
    setBusy(true);
    try { const result = await api.removeSmsGate(); setConfigured(result.configured); setEditing(false); setPassword(""); setMessage("SMSGate credentials removed."); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not remove SMSGate."); }
    finally { setBusy(false); }
  }
  return <section className="grid gap-3 rounded-xl border border-border-default bg-brand-white p-4">
    <div><h3 className="font-bold text-text-primary">SMSGate connection</h3>
      <p className="text-sm text-text-secondary">{configured === null ? "Checking connection settings…" : configured ? "Credentials configured for this gym" : "Add your gym’s SMSGate credentials"}</p></div>
    {!editing && <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy} onClick={() => setEditing(true)}>{configured ? "Update credentials" : "Add credentials"}</Button>
      {configured && <Button variant="secondary" disabled={busy} onClick={() => void remove()}>Remove</Button>}
    </div>}
    {editing && <form onSubmit={event => void save(event)} className="grid gap-3">
      <label className="grid gap-1 text-sm font-semibold">Username<input className="studio-input rounded-lg px-3 py-2" required maxLength={256} autoComplete="off" value={username} onChange={e => setUsername(e.target.value)} /></label>
      <label className="grid gap-1 text-sm font-semibold">Password<input className="studio-input rounded-lg px-3 py-2" required maxLength={256} type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
      <label className="grid gap-1 text-sm font-semibold">Device ID<input className="studio-input rounded-lg px-3 py-2" required maxLength={256} autoComplete="off" value={deviceId} onChange={e => setDeviceId(e.target.value)} /></label>
      <div className="flex gap-2"><Button type="submit" disabled={busy}>Save credentials</Button>
        <Button variant="secondary" disabled={busy} onClick={() => { setEditing(false); setPassword(""); }}>Cancel</Button></div>
    </form>}
    {message && <p role="status" className="text-sm text-text-secondary">{message}</p>}
  </section>;
}
