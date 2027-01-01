import { useState } from "react";
import { CheckCircle2, Clipboard, MessageCircle } from "lucide-react";
import { api } from "../../lib/api";
import { haptic } from "../../lib/feedback";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

type Settings = Awaited<ReturnType<typeof api.trainerWhatsAppFollowups>>;
type Action = Parameters<typeof api.updateTrainerWhatsAppFollowups>[0];

export function TrainerWhatsAppFollowups() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [phone, setPhone] = useState("");
  const [linkMessage, setLinkMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failed, setFailed] = useState(false);

  async function update(action?: Action) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    setFeedback("");
    try {
      const result = action ? await api.updateTrainerWhatsAppFollowups(action) : await api.trainerWhatsAppFollowups();
      setSettings(result);
      if (result.linkMessage) {
        setLinkMessage(result.linkMessage);
        setFeedback(result.linkDelivered ? "A setup message was sent to your WhatsApp. Reply with its FW LINK code to finish. Daily due lists start after verification." : "Copy the code below and send it from your phone to the gym WhatsApp. Daily due lists start after verification.");
      }
      if (result.verified || action?.action === "unlink") setLinkMessage("");
      if (action?.action === "queue") {
        setFeedback(result.queued ? `${result.queued} member balances queued for your WhatsApp.` : "Today's list is already queued, or there are no balances due in the next two days.");
      } else if (action?.action === "daily") {
        setFeedback(result.dailyEnabled ? "Daily due lists are on for 9 AM IST." : "Daily due lists are off.");
      } else if (action?.action === "unlink") {
        setFeedback("Your trainer phone was unlinked.");
      } else if (!action && result.verified) {
        setFeedback("Your phone is verified.");
      } else if (!action && result.challengePending) {
        setFeedback("Still waiting for the link code in the gym’s WhatsApp chat.");
      }
      if (action) haptic("success");
    } catch (error) {
      setFailed(true);
      setFeedback(error instanceof Error ? error.message : "WhatsApp follow-ups are unavailable right now.");
    } finally {
      setBusy(false);
    }
  }

  function copyLinkMessage() {
    void navigator.clipboard.writeText(linkMessage).then(() => {
      setFailed(false);
      setFeedback("Code copied. Send it from your phone to the gym WhatsApp chat.");
    }).catch(() => {
      setFailed(true);
      setFeedback("Select and copy the code below.");
    });
  }

  return (
    <details className="studio-card rounded-[var(--radius-panel)] p-4 sm:p-5" onToggle={(event) => {
      if (event.currentTarget.open && !settings && !busy) void update();
    }}>
      <summary className="focus-ring cursor-pointer rounded-lg font-bold text-text-primary">
        <MessageCircle size={17} className="mr-2 inline text-brand-primary" /> Trainer WhatsApp due list
      </summary>
      <div className="mt-4 grid gap-3">
        <p className="text-sm text-text-secondary">Get members with overdue fees or fees due in the next two days. Check the payment before recording it.</p>
        {!settings && busy && <p role="status" className="animate-pulse text-sm text-text-secondary">Checking your trainer phone…</p>}
        {!settings && failed && <Button variant="secondary" onClick={() => void update()}>Try again</Button>}
        {settings && !settings.verified && (
          <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void update({ action: "link", phone }); }}>
            <Input label="Your personal WhatsApp number" type="tel" value={phone} required maxLength={20}
              placeholder="+91 98765 43210" onChange={(event) => setPhone(event.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="secondary" disabled={busy}>{busy ? "Checking…" : "Send setup code"}</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void update()}>Check verification</Button>
            </div>
          </form>
        )}
        {linkMessage && (
          <div className="rounded-xl bg-surface-raised p-3 text-sm">
            <p>Send this code from your personal WhatsApp to the gym’s WhatsApp within 15 minutes. Then select <strong>Check verification</strong>.</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="select-all font-bold">{linkMessage}</code>
              <Button variant="secondary" onClick={copyLinkMessage} aria-label="Copy WhatsApp link code"><Clipboard size={16} /> Copy</Button>
            </div>
          </div>
        )}
        {settings?.verified && (
          <>
            <p className="text-sm font-bold text-text-primary"><CheckCircle2 size={16} className="mr-2 inline text-status-active" /> Verified trainer phone ····{settings.phoneLast4}</p>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input className="h-4 w-4 accent-brand-primary" type="checkbox" checked={settings.dailyEnabled}
                disabled={busy} onChange={(event) => void update({ action: "daily", enabled: event.target.checked })} />
              Send my due list daily at 9 AM IST
            </label>
            {!settings.sendingAvailable && <p className="text-sm text-text-secondary">WhatsApp sending is paused or unavailable.</p>}
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy || !settings.sendingAvailable} onClick={() => void update({ action: "queue" })}>Send today’s due list</Button>
              <Button variant="secondary" disabled={busy} onClick={() => void update({ action: "unlink" })}>Change my number</Button>
            </div>
          </>
        )}
        {feedback && <p role={failed ? "alert" : "status"} className={`text-sm ${failed ? "text-status-expired" : "text-text-secondary"}`}>{feedback}</p>}
      </div>
    </details>
  );
}
