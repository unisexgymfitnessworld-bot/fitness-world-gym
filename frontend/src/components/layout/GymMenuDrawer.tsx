import { useEffect, useRef, useState } from "react";
import { BarChart3, ClipboardList, MessageSquare, MessagesSquare, RefreshCw, Settings2, SlidersHorizontal, TrendingUp, UsersRound, X } from "lucide-react";
import { api, isApiConfigured } from "../../lib/api";
import { useScrollLock } from "../../hooks/useScrollLock";
import { refreshApp } from "../../lib/refreshApp";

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

export function GymNavigation({ page, whatsapp, onSettings, onNavigate, mobile = false, collapsed = false }: {
  page: string; whatsapp: Connection; onSettings: (tab: SettingsTab) => void;
  onNavigate?: () => void; mobile?: boolean; collapsed?: boolean;
}) {
  return <nav aria-label={mobile ? "Gym sections" : "Dashboard sections"} className={mobile ? "gym-drawer-nav" : "gym-sidebar-nav"}>
    {sections.map(({ page: target, label, icon: Icon }, index) => <a key={target} href={`#${target}`}
      className={page === target ? "gym-sidebar-active" : ""} aria-current={page === target ? "page" : undefined}
      aria-label={label} title={collapsed ? label : undefined} data-section={index} onClick={onNavigate}>
      <Icon size={20} strokeWidth={1.9} aria-hidden="true" /><span className="gym-nav-label">{label}</span>
    </a>)}
    <div className="gym-nav-group">Connections</div>
    <button type="button" className="gym-nav-action" aria-label="WhatsApp" title={collapsed ? "WhatsApp" : undefined} onClick={() => onSettings("whatsapp")}>
      <MessagesSquare size={20} strokeWidth={1.9} className="gym-wa-icon" aria-hidden="true" /><span className="gym-nav-label">WhatsApp</span><WhatsAppIndicator status={whatsapp} />
    </button>
    <button type="button" className="gym-nav-action" aria-label="SMS & status" title={collapsed ? "SMS & status" : undefined} onClick={() => onSettings("status")}>
      <SlidersHorizontal size={20} strokeWidth={1.9} aria-hidden="true" /><span className="gym-nav-label">SMS &amp; status</span>
    </button>
    <button type="button" className="gym-nav-action" aria-label="Settings" title={collapsed ? "Settings" : undefined} onClick={() => onSettings("profile")}>
      <Settings2 size={20} strokeWidth={1.9} aria-hidden="true" /><span className="gym-nav-label">Settings</span>
    </button>
    {mobile && <button type="button" className="gym-nav-action" onClick={() => void refreshApp()}>
      <RefreshCw size={20} strokeWidth={1.9} aria-hidden="true" /><span className="gym-nav-label">Refresh app</span>
    </button>}
  </nav>;
}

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
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    }}>
    <div className="gym-drawer-inner">
      <div className="gym-drawer-heading">
        <div className="gym-sidebar-brand"><span className="gym-sidebar-mark"><img src="/brand/fitness-world-logo-tight.png" alt="" /></span><span><strong>FITNESS WORLD</strong><small>TRAINER DESK</small></span></div>
        <button type="button" className="gym-drawer-close" aria-label="Close gym menu" onClick={onClose}><X size={22} /></button>
      </div>
      <GymNavigation page={page} whatsapp={whatsapp} mobile onNavigate={onClose}
        onSettings={(tab) => { onClose(); onSettings(tab); }} />
    </div>
  </dialog>;
}
