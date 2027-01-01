import { useEffect, useRef, useState } from "react";
import { BarChart3, ClipboardList, MessageSquare, Settings2, TrendingUp, UsersRound, X } from "lucide-react";
import { api, isApiConfigured } from "../../lib/api";
import { useScrollLock } from "../../hooks/useScrollLock";

type Connection = "checking" | "connected" | "disconnected" | "paused" | "unavailable";
type SettingsTab = "profile" | "whatsapp" | "status";

export function useWhatsAppConnection(): Connection {
  const [status, setStatus] = useState<Connection>(isApiConfigured ? "checking" : "unavailable");
  useEffect(() => {
    if (!isApiConfigured) return;
    let active = true;
    let pending = false;
    async function refresh() {
      if (pending || document.visibilityState !== "visible") return;
      pending = true;
      try {
        const result = await api.getWhatsAppGatewayStatus(false);
        if (!active) return;
        if (result.status === "unavailable") setStatus("unavailable");
        else if (result.whatsappEnabled === false || result.whatsappAutoPaused) setStatus("paused");
        else if (result.status === "connected") setStatus("connected");
        else setStatus("disconnected");
      } catch {
        if (active) setStatus("unavailable");
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return status;
}

export function WhatsAppIndicator({ status }: { status: Connection }) {
  const label = { checking: "Checking", connected: "Connected", disconnected: "Not connected", paused: "Paused", unavailable: "Unavailable" }[status];
  return <span className={`wa-indicator wa-${status}`}><span aria-hidden="true" />{label}</span>;
}

const sections = [
  { page: "overview", label: "Overview", icon: BarChart3 },
  { page: "gym-members", label: "Members", icon: UsersRound },
  { page: "gym-followups", label: "Follow-ups", icon: ClipboardList },
  { page: "gym-insights", label: "Performance", icon: TrendingUp },
  { page: "gym-messaging", label: "Messaging", icon: MessageSquare },
] as const;

export function GymMenuDrawer({ open, onClose, page, whatsapp, onSettings }: {
  open: boolean; onClose: () => void; page: string; whatsapp: Connection; onSettings: (tab: SettingsTab) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useScrollLock(open);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1200px)");
    const onChange = () => { if (desktop.matches) onClose(); };
    desktop.addEventListener("change", onChange);
    return () => desktop.removeEventListener("change", onChange);
  }, [onClose]);

  return <dialog ref={dialog} className="gym-menu-drawer" aria-label="Gym menu" onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="gym-drawer-inner">
      <div className="gym-drawer-heading">
        <div className="gym-sidebar-brand"><span className="gym-sidebar-mark"><img src="/brand/fitness-world-logo-tight.png" alt="" /></span><span><strong>FITNESS WORLD</strong><small>TRAINER DESK</small></span></div>
        <button type="button" className="gym-drawer-close" aria-label="Close gym menu" onClick={onClose}><X size={22} /></button>
      </div>
      <nav aria-label="Gym sections" className="gym-drawer-nav">
        {sections.map(({ page: target, label, icon: Icon }) => <a key={target} href={`#${target}`}
          aria-current={page === target ? "page" : undefined} onClick={onClose}>
          <Icon size={20} />{label}
        </a>)}
        <p>Connections</p>
        <button type="button" onClick={() => onSettings("whatsapp")}><MessageSquare size={20} className="text-green-700" />WhatsApp <WhatsAppIndicator status={whatsapp} /></button>
        <button type="button" onClick={() => onSettings("status")}><Settings2 size={20} />SMS &amp; status</button>
        <button type="button" onClick={() => onSettings("profile")}><Settings2 size={20} />Settings</button>
      </nav>
    </div>
  </dialog>;
}
