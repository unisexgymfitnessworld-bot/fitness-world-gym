import { useState, useEffect, useCallback, useId, useRef, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Camera, CalendarDays, FileText, HelpCircle, Key, Loader2, LockKeyhole, Plus, Save, ShieldCheck, Trash2, Upload, User, UsersRound, Maximize2, Minimize2, MessageCircle, Settings } from "lucide-react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { useAppStore } from "../../store/useAppStore";
import { friendlyAuthError } from "../../lib/authMessages";
import { supabase, isSupabaseConfigured } from "../../lib/supabase";
import { formatDisplayDate, openQrPreviewWindow, todayISO } from "../../lib/utils";
import { passwordChangeSchema } from "../../lib/validations";
import { compressImage } from "../../lib/imageCompression";
import { api, isApiConfigured } from "../../lib/api";
import { haptic } from "../../lib/feedback";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import { TrainerWhatsAppFollowups } from "../followups/TrainerWhatsAppFollowups";
import { WorkspaceSettingsPanel } from "./WorkspaceSettingsPanel";
import { TrainerAvatar } from "./TrainerAvatar";
import type { GymClosure, OwnerReportSettings, Trainer } from "../../types";

interface SettingsModalProps {
  open: boolean;
  trainer: Trainer;
  onClose: () => void;
  initialTab?: "profile" | "whatsapp" | "status";
}

export function SettingsModal({ open, trainer, onClose, initialTab = "profile" }: SettingsModalProps) {
  const setTrainer = useAppStore((state) => state.setTrainer);
  const pushToast = useAppStore((state) => state.pushToast);

  const [activeTab, setActiveTab] = useState<"profile" | "access" | "whatsapp" | "schedule" | "reports" | "status">("profile");
  useEffect(() => { if (open) setActiveTab(initialTab); }, [open, initialTab]);
  const trainerSettings = trainer.role !== "developer";
  const [isQrExpanded, setIsQrExpanded] = useState<boolean>(false);
  const qrDialogTitleId = useId();

  const [name, setName] = useState(trainer.name);
  const [email, setEmail] = useState(trainer.email);
  const [avatar, setAvatar] = useState(trainer.avatar ?? "");
  const [saving, setSaving] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [gymClosures, setGymClosures] = useState<GymClosure[]>([]);
  const [closuresLoading, setClosuresLoading] = useState(false);
  const [closureDate, setClosureDate] = useState(todayISO());
  const [closureName, setClosureName] = useState("");
  const [savingClosure, setSavingClosure] = useState(false);
  const [ownerReportSettings, setOwnerReportSettings] = useState<OwnerReportSettings | null>(null);
  const [ownerReportForm, setOwnerReportForm] = useState({
    monthlyReportEnabled: false,
    emailEnabled: false,
    whatsappEnabled: true,
    whatsappRecipient: "",
  });
  const [ownerReportLoading, setOwnerReportLoading] = useState(false);
  const [ownerReportSaving, setOwnerReportSaving] = useState(false);

  // WhatsApp Gateway states
  const [gatewayStatus, setGatewayStatus] = useState<string>("checking");
  const [pendingInboundClaims, setPendingInboundClaims] = useState(0);
  const [gatewayUrl, setGatewayUrl] = useState<string>("");
  const [canManageGateway, setCanManageGateway] = useState(false);
  const [gatewayQrImage, setGatewayQrImage] = useState<string | null>(null);
  const [loadingGateway, setLoadingGateway] = useState<boolean>(false);
  const gatewayRequestInFlight = useRef(false);
  const [resettingGateway, setResettingGateway] = useState<boolean>(false);
  const [notificationStatus, setNotificationStatus] = useState<{
    smsEnabled: boolean;
    smsConfigured: boolean;
    smsAutoPaused: boolean;
    whatsappEnabled: boolean;
    whatsAppConfigured: boolean;
    whatsappAutoPaused: boolean;
  } | null>(null);
  const qrDialogRef = useDialogAccessibility<HTMLDivElement>({ open: isQrExpanded && Boolean(gatewayQrImage), onClose: () => setIsQrExpanded(false) });

  const fetchGatewayStatus = useCallback(async (background = false) => {
    if (!isApiConfigured) {
      setGatewayStatus("unavailable");
      setGatewayQrImage(null);
      setNotificationStatus(null);
      return;
    }

    if (gatewayRequestInFlight.current) return;
    gatewayRequestInFlight.current = true;
    if (!background) setLoadingGateway(true);
    try {
      const res = await api.getWhatsAppGatewayStatus();
      if (res && res.status) {
        setGatewayStatus(res.status);
      }
      setPendingInboundClaims(res?.pendingInboundClaims ?? 0);
      setGatewayQrImage(res?.qrImage ?? null);
      setGatewayUrl(res?.gatewayUrl ?? "");
      setCanManageGateway(res?.canManageGateway === true);
      if (typeof res?.smsConfigured === "boolean" && typeof res?.whatsAppConfigured === "boolean") {
        setNotificationStatus({
          smsEnabled: res.smsEnabled ?? true,
          smsConfigured: res.smsConfigured,
          smsAutoPaused: res.smsAutoPaused ?? false,
          whatsappEnabled: res.whatsappEnabled ?? true,
          whatsAppConfigured: res.whatsAppConfigured,
          whatsappAutoPaused: res.whatsappAutoPaused ?? false,
        });
      }
    } catch (err) {
      console.warn("Failed to fetch WhatsApp gateway status:", err);
      setGatewayStatus("unavailable");
      setGatewayQrImage(null);
      setGatewayUrl("");
      setCanManageGateway(false);
      setNotificationStatus(null);
    } finally {
      gatewayRequestInFlight.current = false;
      setLoadingGateway(false);
    }
  }, []);

  async function handleResetGateway() {
    if (!window.confirm("Are you sure you want to disconnect the current WhatsApp session? This will force a new QR code scan.")) {
      return;
    }
    setResettingGateway(true);
    try {
      await api.resetWhatsAppGateway();
      setGatewayQrImage(null);
      pushToast({
        title: "Session Disconnected",
        message: "WhatsApp session cleared. Scan the new QR code to reconnect.",
        tone: "success",
      });
      setTimeout(() => {
        void fetchGatewayStatus();
      }, 1000);
    } catch (err) {
      pushToast({
        title: "Disconnect Failed",
        message: err instanceof Error ? err.message : "Unable to reset WhatsApp gateway.",
        tone: "error",
      });
    } finally {
      setResettingGateway(false);
    }
  }

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      e.target.value = "";
      if (!file.type.startsWith("image/") || file.size > 10_000_000) {
        pushToast({ title: "Choose an image", message: "Please select an image smaller than 10 MB.", tone: "error" });
        return;
      }
      try {
        const compressed = await compressImage(file);
        setAvatar(compressed);
      } catch (err) {
        console.error("Image compression failed:", err);
        pushToast({ title: "Couldn’t read photo", message: "Try a JPG or PNG image.", tone: "error" });
      }
    }
  };

  // Sync state with prop updates
  useEffect(() => {
    setName(trainer.name);
    setEmail(trainer.email);
    setAvatar(trainer.avatar ?? "");
  }, [trainer]);

  useEffect(() => {
    if (open) {
      void fetchGatewayStatus();
    } else {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }
  }, [open, fetchGatewayStatus]);

  useEffect(() => {
    if (!open || activeTab !== "schedule") return;
    if (!isApiConfigured) {
      setClosuresLoading(false);
      setGymClosures([]);
      return;
    }
    let current = true;
    setClosuresLoading(true);
    void api.gymClosures().then((closures) => {
      if (current) setGymClosures(closures);
    }).catch((error: unknown) => {
      if (!current) return;
      pushToast({
        title: "Schedule unavailable",
        message: error instanceof Error ? error.message : "Gym closure dates could not be loaded.",
        tone: "error",
      });
    }).finally(() => {
      if (current) setClosuresLoading(false);
    });
    return () => {
      current = false;
    };
  }, [activeTab, open, pushToast]);

  useEffect(() => {
    if (!open || activeTab !== "reports") return;
    if (!isApiConfigured) {
      setOwnerReportSettings(null);
      return;
    }
    let current = true;
    setOwnerReportLoading(true);
    void api.ownerReportSettings().then((settings) => {
      if (!current) return;
      setOwnerReportSettings(settings);
      setOwnerReportForm({
        monthlyReportEnabled: settings.monthlyReportEnabled,
        emailEnabled: settings.emailEnabled,
        whatsappEnabled: settings.whatsappEnabled,
        whatsappRecipient: settings.whatsappRecipient,
      });
    }).catch((error: unknown) => {
      if (!current) return;
      pushToast({ title: "Owner reports unavailable", message: error instanceof Error ? error.message : "Report settings could not be loaded.", tone: "error" });
    }).finally(() => {
      if (current) setOwnerReportLoading(false);
    });
    return () => { current = false; };
  }, [activeTab, open, pushToast]);

  async function saveOwnerReportSettings(): Promise<void> {
    if (!isApiConfigured || ownerReportSaving) return;
    setOwnerReportSaving(true);
    try {
      const saved = await api.saveOwnerReportSettings(ownerReportForm);
      setOwnerReportSettings(saved);
      setOwnerReportForm({
        monthlyReportEnabled: saved.monthlyReportEnabled,
        emailEnabled: saved.emailEnabled,
        whatsappEnabled: saved.whatsappEnabled,
        whatsappRecipient: saved.whatsappRecipient,
      });
      haptic("success");
      pushToast({ title: "Monthly report settings saved", message: "The selected channels will receive the report on the last day of the month at 9 AM India time.", tone: "success" });
    } catch (error) {
      pushToast({ title: "Couldn’t save report settings", message: error instanceof Error ? error.message : "Please try again.", tone: "error" });
    } finally {
      setOwnerReportSaving(false);
    }
  }

  async function addGymClosure(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!isApiConfigured || savingClosure || !closureName.trim()) return;
    setSavingClosure(true);
    try {
      const closure = await api.createGymClosure(closureDate, closureName.trim());
      setGymClosures((current) => [...current.filter((entry) => entry.id !== closure.id), closure].sort((a, b) => a.closureDate.localeCompare(b.closureDate)));
      setClosureName("");
      setClosureDate(todayISO());
      haptic("success");
      pushToast({ title: "Closure added", message: `${closure.name} · ${formatDisplayDate(closure.closureDate)}`, tone: "success" });
    } catch (error) {
      pushToast({ title: "Couldn’t add closure", message: error instanceof Error ? error.message : "Please try again.", tone: "error" });
    } finally {
      setSavingClosure(false);
    }
  }

  async function removeGymClosure(closure: GymClosure): Promise<void> {
    try {
      await api.deleteGymClosure(closure.id);
      setGymClosures((current) => current.filter((entry) => entry.id !== closure.id));
      haptic("success");
      pushToast({ title: "Closure removed", message: `${closure.name} is no longer on the gym calendar.`, tone: "success" });
    } catch (error) {
      pushToast({ title: "Couldn’t remove closure", message: error instanceof Error ? error.message : "Please try again.", tone: "error" });
    }
  }

  // Keep an open status screen current after a connection drops or recovers.
  useEffect(() => {
    if (!open || (activeTab !== "whatsapp" && activeTab !== "status") || !isApiConfigured) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void fetchGatewayStatus(true);
    };
    refresh();
    const interval = setInterval(refresh, gatewayStatus === "connected" ? 30_000 : 5_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [open, activeTab, gatewayStatus, fetchGatewayStatus]);

  async function handleSave() {
    if (!name.trim()) {
      pushToast({
        title: "Validation Error",
        message: "Trainer name cannot be empty.",
        tone: "error",
      });
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      pushToast({
        title: "Validation Error",
        message: "Please enter a valid email address.",
        tone: "error",
      });
      return;
    }

    setSaving(true);
    try {
      let emailChangeTriggered = false;
      if (isSupabaseConfigured && supabase) {
        const updatePayload: any = {
          data: {
            name: name.trim(),
            avatar: avatar || null,
          },
        };

        if (email.trim().toLowerCase() !== trainer.email.toLowerCase()) {
          updatePayload.email = email.trim().toLowerCase();
          emailChangeTriggered = true;
        }

        const { error } = await supabase.auth.updateUser(updatePayload);
        if (error) {
          throw new Error(error.message);
        }
      }

      setTrainer({
        ...trainer,
        name: name.trim(),
        email: email.trim().toLowerCase(),
        avatar: avatar || undefined,
      });

      pushToast({
        title: "Settings Saved",
        message: emailChangeTriggered 
          ? "Profile updated. Please verify the confirmation link sent to your new email."
          : "Your profile details have been successfully updated.",
        tone: "success",
      });
      onClose();
    } catch (err) {
      pushToast({
        title: "Save Failed",
        message: err instanceof Error ? err.message : "Unable to save profile changes.",
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handlePasswordChange() {
    const parsed = passwordChangeSchema.safeParse({
      currentPassword,
      password: newPassword,
      confirmPassword,
    });

    if (!parsed.success) {
      pushToast({
        title: "Password Check Failed",
        message: parsed.error.issues[0]?.message ?? "Check the password fields.",
        tone: "error",
      });
      return;
    }

    if (!isSupabaseConfigured || !supabase) {
      pushToast({
        title: "Password Change Disabled",
        message: "Supabase auth is not configured for this deployment.",
        tone: "error",
      });
      return;
    }

    setChangingPassword(true);
    try {
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: trainer.email,
        password: parsed.data.currentPassword,
      });
      if (verifyError) {
        throw new Error("Current password is incorrect. Try again or use Forgot password from the sign in screen.");
      }

      const { error: updateError } = await supabase.auth.updateUser({
        password: parsed.data.password,
      });
      if (updateError) {
        throw updateError;
      }

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      pushToast({
        title: "Password Changed",
        message: "Your new password is active for the next sign in.",
        tone: "success",
      });
    } catch (err) {
      pushToast({
        title: "Password Change Failed",
        message: friendlyAuthError(err),
        tone: "error",
      });
    } finally {
      setChangingPassword(false);
    }
  }

  return (
    <Modal open={open} title="Fitness World Settings" onClose={onClose}>
      <nav aria-label="Settings sections" className="sticky top-0 z-20 mb-4 grid grid-cols-2 gap-1.5 border-b border-border-default bg-brand-white pb-3 pt-1 sm:flex sm:gap-2 sm:overflow-x-auto [scrollbar-width:thin] [&>button]:min-h-10 [&>button]:rounded-lg [&>button]:border [&>button]:border-border-default [&>button]:bg-surface-raised [&>button]:px-2 [&>button]:text-left [&>button]:normal-case sm:[&>button]:shrink-0 sm:[&>button]:whitespace-nowrap">

        <button
          type="button"
          onClick={() => setActiveTab("profile")}
          className={`flex items-center justify-center gap-1 px-2 py-2 text-[11px] font-black uppercase tracking-normal transition-all border-b-2 cursor-pointer min-w-0 ${
            activeTab === "profile"
              ? "border-brand-primary text-brand-primary font-black"
              : "border-transparent text-text-secondary hover:text-text-primary"
          }`}
        >
          <User size={13} />
          Profile
        </button>
        {trainerSettings && <button
          type="button"
          aria-pressed={activeTab === "access"}
          onClick={() => setActiveTab("access")}
          className={`flex min-w-0 cursor-pointer items-center justify-center gap-1 border-b-2 px-2 py-2 text-[11px] font-black uppercase tracking-normal transition-all ${activeTab === "access" ? "border-brand-primary text-brand-primary" : "border-transparent text-text-secondary hover:text-text-primary"}`}
        >
          <UsersRound size={13} />
          Gym access
        </button>}
        <button
          type="button"
          onClick={() => setActiveTab("whatsapp")}
          className={`flex items-center justify-center gap-1 px-2 py-2 text-[11px] font-black uppercase tracking-normal transition-all border-b-2 cursor-pointer min-w-0 ${
            activeTab === "whatsapp"
              ? "border-brand-primary text-brand-primary font-black"
              : "border-transparent text-text-secondary hover:text-text-primary"
          }`}
        >
          <MessageCircle size={13} />
          WhatsApp Link
        </button>
        {trainerSettings && <button
          type="button"
          onClick={() => setActiveTab("schedule")}
          className={`flex items-center justify-center gap-1 px-2 py-2 text-[11px] font-black uppercase tracking-normal transition-all border-b-2 cursor-pointer min-w-0 ${
            activeTab === "schedule"
              ? "border-brand-primary text-brand-primary font-black"
              : "border-transparent text-text-secondary hover:text-text-primary"
          }`}
        >
          <CalendarDays size={13} />
          Gym Days
        </button>}
        {trainerSettings && <button
          type="button"
          onClick={() => setActiveTab("reports")}
          className={`flex items-center justify-center gap-1 px-2 py-2 text-[11px] font-black uppercase tracking-normal transition-all border-b-2 cursor-pointer min-w-0 ${
            activeTab === "reports"
              ? "border-brand-primary text-brand-primary font-black"
              : "border-transparent text-text-secondary hover:text-text-primary"
          }`}
        >
          <FileText size={13} />
          Owner report
        </button>}
        <button
          type="button"
          onClick={() => setActiveTab("status")}
          className={`flex items-center justify-center gap-1 px-2 py-2 text-[11px] font-black uppercase tracking-normal transition-all border-b-2 cursor-pointer min-w-0 ${
            activeTab === "status"
              ? "border-brand-primary text-brand-primary font-black"
              : "border-transparent text-text-secondary hover:text-text-primary"
          }`}
        >
          <Settings size={13} />
          Reminders Status
        </button>
      </nav>

      <div className="grid gap-6 py-2 text-text-primary">
        {trainerSettings && activeTab === "access" && (isApiConfigured
          ? <WorkspaceSettingsPanel email={trainer.email} view="access" />
          : <p className="text-sm text-text-secondary">Shared gym access is available once this app connects to the gym workspace.</p>)}
        {activeTab === "profile" && (
          <>
            {/* Profile Edit Panel */}
            <section className="rounded-xl bg-surface-raised/80 p-5 border border-border-default/60 grid gap-4 hover:border-brand-primary/20 transition-all duration-300 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <h3 className="text-[13px] font-black uppercase tracking-wider text-text-muted flex items-center gap-2">
                <span className="p-1 rounded-md bg-brand-primary/10 text-brand-primary">
                  <User size={14} />
                </span>
                <span>Trainer Profile</span>
              </h3>

              <div className="flex flex-col sm:flex-row items-center gap-4">
                {/* Avatar Uploader */}
                <div 
                  className="relative group flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border-default bg-brand-white shadow-sm ring-2 ring-brand-primary/20 cursor-pointer"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <TrainerAvatar trainer={{ ...trainer, name: name || trainer.name, email: email || trainer.email, avatar: avatar || undefined }} className="h-full w-full object-cover" />
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 opacity-0 transition-opacity group-hover:opacity-100">
                    <Camera size={18} className="text-white mb-0.5" />
                    <span className="text-[10px] font-bold text-white uppercase">Upload</span>
                  </div>
                </div>

                {/* Hidden inputs for gallery selection and direct camera capture */}
                <input
                  type="file"
                  ref={fileInputRef}
                  accept="image/*"
                  className="hidden"
                  onChange={handleImageFile}
                />
                <input
                  type="file"
                  ref={cameraInputRef}
                  accept="image/*"
                  capture="user"
                  className="hidden"
                  onChange={handleImageFile}
                />

                <div className="grid gap-2 w-full text-center sm:text-left">
                  <span className="block text-[13px] text-text-muted font-bold tracking-wide">{trainer.email}</span>
                  
                  <div className="flex flex-wrap gap-2 justify-center sm:justify-start">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border-default bg-brand-white text-[11px] font-bold text-text-primary hover:bg-surface-raised shadow-sm transition-all cursor-pointer"
                    >
                      <Upload size={12} className="text-text-secondary" />
                      Upload Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border-default bg-brand-white text-[11px] font-bold text-text-primary hover:bg-surface-raised shadow-sm transition-all cursor-pointer"
                    >
                      <Camera size={12} className="text-brand-primary" />
                      Take Live Photo
                    </button>
                  </div>

                  {avatar && (
                    <button
                      type="button"
                      className="text-center sm:text-left text-[11px] font-extrabold text-status-expired hover:underline mt-0.5"
                      onClick={() => setAvatar("")}
                    >
                      Remove Avatar Photo
                    </button>
                  )}
                </div>
              </div>

              <fieldset className="grid gap-2">
                <legend className="text-sm font-bold">Choose a profile picture</legend>
                <p className="text-xs text-text-secondary">Pick an illustration or upload your own photo, then save your profile.</p>
                <div className="flex flex-wrap gap-3">
                  {[
                    ...[1, 2, 3, 4].map((number) => ({ src: `/avatars/trainer-${number}.svg`, label: `Trainer illustration ${number}` })),
                    { src: "/avatars/fitness-portrait.png", label: "Fitness portrait" },
                  ].map(({ src, label }) => (
                    <button key={src} type="button" aria-label={label} aria-pressed={avatar === src}
                      className={`gym-avatar-choice ${avatar === src ? "is-selected" : ""}`}
                      onClick={() => setAvatar(src)}>
                      <img src={src} alt="" />
                    </button>
                  ))}
                </div>
              </fieldset>

              <div className="grid gap-3">
                <Input
                  label="Trainer Display Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={saving}
                  placeholder="e.g. Trainer Name"
                />
                <Input
                  label="Email Address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={saving}
                  placeholder="trainer@fitnessworld.in"
                />
                <p className="text-[11px] font-semibold text-text-secondary leading-normal italic px-1">
                  Note: Changing your email will send a verification link to confirm the new address before it updates.
                </p>
                <Button
                  className="settings-save-action mt-1"
                  disabled={saving}
                  onClick={handleSave}
                >
                  {saving ? <Loader2 size={16} className="animate-spin mr-2" /> : <Save size={16} className="mr-2" />}
                  Save Profile Details
                </Button>
              </div>
            </section>

            {/* Account Password */}
            <section className="rounded-xl bg-surface-raised/80 p-5 border border-border-default/60 grid gap-4 hover:border-brand-primary/20 transition-all duration-300 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
              <h3 className="text-[13px] font-black uppercase tracking-wider text-text-muted flex items-center gap-2">
                <span className="p-1 rounded-md bg-brand-primary/10 text-brand-primary">
                  <LockKeyhole size={14} />
                </span>
                <span>Account Password</span>
              </h3>
              <div className="grid gap-3">
                <Input
                  label="Current Password"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  disabled={changingPassword}
                  autoComplete="current-password"
                  placeholder="Enter current password"
                />
                <Input
                  label="New Password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  disabled={changingPassword}
                  autoComplete="new-password"
                  placeholder="At least 12 characters"
                />
                <Input
                  label="Confirm New Password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={changingPassword}
                  autoComplete="new-password"
                  placeholder="Re-enter new password"
                />
                <Button
                  className="settings-save-action mt-1"
                  disabled={changingPassword}
                  onClick={handlePasswordChange}
                >
                  {changingPassword ? <Loader2 size={16} className="animate-spin mr-2" /> : <ShieldCheck size={16} className="mr-2" />}
                  Change Password
                </Button>
              </div>
            </section>
          </>
        )}

        {activeTab === "whatsapp" && (<>
          /* WhatsApp Gateway Session Card */
          <section className="rounded-xl bg-surface-raised/80 p-5 border border-border-default/60 grid gap-4 hover:border-brand-primary/20 transition-all duration-300 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
            <h3 className="text-[13px] font-black uppercase tracking-wider text-text-muted flex items-center gap-2">
              <span className="p-1 rounded-md bg-brand-primary/10 text-brand-primary">
                <MessageCircle size={14} />
              </span>
              <span>WhatsApp Device Connection</span>
            </h3>

            <p className="text-[12px] text-text-secondary leading-relaxed font-semibold">
              Connect your gym's WhatsApp to dispatch automated reminders. Scan the QR code below using WhatsApp on your mobile phone.
            </p>

            <div className="grid gap-4 items-center justify-center text-center">
              {gatewayStatus === "unavailable" && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3.5 text-center text-amber-700 text-[12px] font-bold flex flex-col items-center gap-1.5 max-w-[320px] mx-auto shadow-sm">
                  <span>Warning: Cloud status check failed. If your gateway is running locally, it may still function.</span>
                  <button
                    type="button"
                    className="text-[10px] font-black text-brand-primary underline hover:opacity-80 cursor-pointer"
                    onClick={() => void fetchGatewayStatus()}
                    disabled={loadingGateway}
                  >
                    {loadingGateway ? "Rechecking..." : "Recheck Status"}
                  </button>
                </div>
              )}

              {gatewayUrl && (
                  <div className="flex flex-col items-center">
                    <div className="relative mx-auto mb-2 grid max-w-full place-items-center overflow-hidden rounded-xl border border-border-default/80 bg-white shadow-sm" style={{ width: '300px', height: '320px' }}>
                      {gatewayQrImage ? (
                        <img src={gatewayQrImage} alt="Private WhatsApp pairing QR code" className="h-full w-full object-contain p-3" referrerPolicy="no-referrer" />
                      ) : (
                        <div className="grid max-w-[230px] justify-items-center gap-2 px-4">
                          <p role="status" className="text-center text-sm font-semibold text-text-secondary">
                            {gatewayStatus === "connected" ? "WhatsApp is linked to this gym." : "Waiting for the private pairing code…"}
                          </p>
                          {gatewayStatus !== "connected" && gatewayStatus !== "unavailable" && gatewayStatus !== "unconfigured" && (
                            <button type="button" onClick={() => void fetchGatewayStatus()} disabled={loadingGateway}
                              className="rounded-lg border border-border-default bg-white px-3 py-2 text-xs font-bold text-brand-primary disabled:opacity-60">
                              {loadingGateway ? "Checking…" : "Check for QR code"}
                            </button>
                          )}
                        </div>
                      )}
                      {/* Hoverable Maximize Button */}
                      {gatewayQrImage ? <button
                        type="button"
                        aria-label="Expand WhatsApp QR code"
                        onClick={() => {
                          setIsQrExpanded(true);
                        }}
                        className="absolute top-2.5 right-2.5 p-2 rounded-lg bg-black/75 hover:bg-black/90 text-white transition-all shadow-md hover:scale-105 cursor-pointer z-10 border border-white/10"
                        title="Expand QR Code"
                      >
                        <Maximize2 size={15} />
                      </button> : null}
                    </div>

                  </div>
                )}

                <div className="flex flex-col items-center gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] font-bold text-text-secondary">WhatsApp Status:</span>
                    <span className={`text-[11px] font-black uppercase tracking-wider border rounded-full px-2 py-0.5 ${
                      gatewayStatus === "connected" 
                        ? "bg-green-100 border-green-200 text-status-active" 
                        : gatewayStatus === "qr_ready"
                        ? "bg-blue-100 border-blue-200 text-blue-600 animate-pulse"
                        : "bg-amber-100 border-amber-200 text-amber-600"
                    }`}>
                      {gatewayStatus === "connected"
                        ? "Connected"
                        : gatewayStatus === "qr_ready"
                        ? "Ready to Link"
                        : gatewayStatus === "connecting"
                        ? "Connecting..."
                        : gatewayStatus === "disconnected"
                        ? "Connection Failed"
                        : gatewayStatus === "unconfigured"
                        ? "Not Configured"
                        : gatewayStatus === "unavailable"
                        ? "Offline"
                        : gatewayStatus}
                    </span>
                  </div>

                  {pendingInboundClaims > 0 && (
                    <p role="status" className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
                      {pendingInboundClaims} incoming payment {pendingInboundClaims === 1 ? "message is" : "messages are"} safely queued and will sync when the API is reachable.
                    </p>
                  )}

                  {gatewayStatus === "unconfigured" && (
                    <p className="text-[11px] text-amber-700 font-bold max-w-[300px] text-center mt-1">
                      Set the gym’s WhatsApp gateway URL and access token in Developer Settings first.
                    </p>
                  )}
                  
                  {gatewayStatus === "disconnected" && canManageGateway && (
                    <p className="text-[11px] text-red-500/80 font-bold max-w-[280px] text-center mt-1">
                      If your phone says "failed to link", please click "Disconnect WhatsApp" below and scan the new QR code.
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2 mt-2 justify-center">
                    <Button
                      type="button"
                      variant="secondary"
                      className="h-8 text-[11px] font-black cursor-pointer"
                      onClick={() => {
                        void fetchGatewayStatus();
                      }}
                      disabled={loadingGateway || resettingGateway}
                    >
                      Refresh Status
                    </Button>

                    {gatewayUrl && (
                      <>
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-8 text-[11px] font-black cursor-pointer bg-blue-50 border-blue-200 text-blue-600 hover:bg-blue-100"
                          onClick={() => {
                            setIsQrExpanded(true);
                          }}
                          disabled={!gatewayQrImage}
                        >
                          <Maximize2 size={12} className="mr-1 inline-block" />
                          Expand View
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-8 text-[11px] font-black cursor-pointer"
                          onClick={() => {
                            if (gatewayQrImage && !openQrPreviewWindow(gatewayQrImage)) {
                              pushToast({
                                title: "Pop-up blocked",
                                message: "Allow pop-ups for GymOS or use Expand View to scan the QR code.",
                                tone: "error",
                              });
                            }
                          }}
                          disabled={!gatewayQrImage}
                        >
                          Open in New Tab
                        </Button>
                      </>
                    )}
                    
                    {canManageGateway && <Button
                      type="button"
                      variant="danger"
                      className="h-8 text-[11px] font-black cursor-pointer"
                      onClick={handleResetGateway}
                      disabled={loadingGateway || resettingGateway}
                    >
                      {resettingGateway ? "Disconnecting..." : "Disconnect WhatsApp"}
                    </Button>}
                  </div>
                </div>
              </div>
          </section>
          {isApiConfigured && trainerSettings && <TrainerWhatsAppFollowups />}
        </>)}

        {activeTab === "schedule" && (
          <section className="rounded-xl border border-border-default/60 bg-surface-raised/80 p-5 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-primary/10 text-brand-primary">
                <CalendarDays size={19} />
              </span>
              <div>
                <h3 className="text-[15px] font-black text-text-primary">Gym hours & closure dates</h3>
                <p className="mt-1 text-[13px] font-semibold leading-5 text-text-secondary">
                  Sundays are weekly off. Add public holidays or special leave days here. Check-ins are blocked on closed days; membership dates continue on the calendar.
                </p>
              </div>
            </div>

            <form onSubmit={(event) => void addGymClosure(event)} className="mt-5 grid gap-3 sm:grid-cols-[1fr_1.2fr_auto] sm:items-end">
              <Input label="Closed date" type="date" min={todayISO()} value={closureDate} onChange={(event) => setClosureDate(event.target.value)} required disabled={!isApiConfigured || savingClosure} />
              <Input label="Reason" value={closureName} onChange={(event) => setClosureName(event.target.value)} placeholder="e.g. Public holiday" maxLength={80} required disabled={!isApiConfigured || savingClosure} />
              <Button type="submit" disabled={!isApiConfigured || savingClosure || !closureName.trim()}>
                {savingClosure ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                Add closure
              </Button>
            </form>

            {!isApiConfigured ? (
              <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">Connect the gym workspace to save closure dates.</p>
            ) : closuresLoading ? (
              <p className="mt-4 text-sm font-semibold text-text-secondary">Loading the gym calendar…</p>
            ) : gymClosures.length > 0 ? (
              <ul className="mt-4 grid gap-2" aria-label="Scheduled gym closures">
                {gymClosures.map((closure) => (
                  <li key={closure.id} className="flex items-center justify-between gap-3 rounded-xl border border-border-default bg-brand-white px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-50 text-amber-800"><CalendarDays size={17} /></span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-bold text-text-primary">{closure.name}</span>
                        <span className="block text-xs font-semibold text-text-secondary">{formatDisplayDate(closure.closureDate)}</span>
                      </span>
                    </div>
                    <Button type="button" variant="icon" aria-label={`Remove ${closure.name} closure`} onClick={() => void removeGymClosure(closure)}>
                      <Trash2 size={16} />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="mt-4 grid justify-items-center rounded-xl border border-dashed border-border-default bg-brand-white px-4 py-6 text-center">
                <span className="grid h-11 w-11 place-items-center rounded-full bg-brand-primary/10 text-brand-primary"><CalendarDays size={20} /></span>
                <p className="mt-2 text-sm font-black text-text-primary">No extra closure dates yet</p>
                <p className="mt-1 text-xs font-semibold text-text-secondary">Sundays are already marked as gym off days.</p>
              </div>
            )}
          </section>
        )}

        {activeTab === "reports" && (
          <section className="grid gap-4">
            <div className="flex items-start gap-3 rounded-xl border border-border-default/60 bg-surface-raised/80 p-5">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-primary/10 text-brand-primary">
                <FileText size={19} />
              </span>
              <div>
                <h3 className="text-[15px] font-black text-text-primary">Monthly paid and balance report</h3>
                <p className="mt-1 text-[13px] font-semibold leading-5 text-text-secondary">
                  One report is prepared on the last day of each month at 9:00 AM India time. It uses recorded receipts and the current member balance ledger.
                </p>
              </div>
            </div>

            <label className="flex items-center justify-between gap-4 rounded-xl border border-border-default bg-brand-white p-4">
              <span>
                <span className="block text-sm font-black text-text-primary">Send the monthly report</span>
                <span className="mt-1 block text-xs font-semibold text-text-secondary">Reports wait safely until a trainer number is verified.</span>
              </span>
              <input
                type="checkbox"
                className="h-5 w-5 accent-brand-primary"
                checked={ownerReportForm.monthlyReportEnabled}
                onChange={(event) => setOwnerReportForm((form) => ({ ...form, monthlyReportEnabled: event.target.checked }))}
                disabled={!isApiConfigured || ownerReportLoading || ownerReportSaving}
              />
            </label>

            <p className="rounded-xl border border-border-default bg-surface-raised p-3 text-sm font-semibold text-text-secondary">Monthly reports go only to trainers who verified their WhatsApp number in WhatsApp Link. You can turn the schedule on now; delivery begins after phone verification.</p>

            {!isApiConfigured ? (
              <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900">Connect the gym API before saving report settings.</p>
            ) : ownerReportLoading ? (
              <p role="status" className="rounded-xl bg-surface-raised p-3 text-sm font-semibold text-text-secondary">Loading owner report settings…</p>
            ) : null}

            {ownerReportSettings?.lastReport ? (
              <div className="rounded-xl border border-border-default bg-brand-white p-4">
                <p className="text-sm font-black text-text-primary">Latest report · {formatDisplayDate(ownerReportSettings.lastReport.periodStart)}</p>
                <p className="mt-1 text-xs font-semibold text-text-secondary">
                  {ownerReportSettings.lastReport.sent} sent · {ownerReportSettings.lastReport.pending} queued · {ownerReportSettings.lastReport.failed} failed · {ownerReportSettings.lastReport.unknown} need review
                </p>
              </div>
            ) : null}

            <div className="flex justify-end">
              <Button type="button" onClick={() => void saveOwnerReportSettings()} disabled={!isApiConfigured || ownerReportLoading || ownerReportSaving}>
                {ownerReportSaving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                {ownerReportSaving ? "Saving…" : "Save report settings"}
              </Button>
            </div>
          </section>
        )}

        {activeTab === "status" && (() => {
          const smsState = !isApiConfigured
            ? { label: "Offline", tone: "bad" as const, note: "API URL is not connected in this preview build." }
            : gatewayStatus === "unavailable"
              ? { label: "Unavailable", tone: "warn" as const, note: "We couldn’t check messaging right now. Open WhatsApp Link to try again." }
            : !notificationStatus
              ? { label: "Checking", tone: "warn" as const, note: "Checking live SMS gateway configuration..." }
              : !notificationStatus.smsEnabled
                ? { label: "Disabled", tone: "bad" as const, note: "Turned off in Developer Settings." }
                : !notificationStatus.smsConfigured
                  ? { label: "Not Configured", tone: "warn" as const, note: "Add SMSGate credentials in SMS & status → SMSGate connection." }
                  : notificationStatus.smsAutoPaused
                    ? { label: "Paused", tone: "warn" as const, note: "Manual SMS works, but scheduled 9 AM SMS reminders are paused." }
                    : { label: "Enabled", tone: "ok" as const, note: "Sends text reminders at 9:00 AM IST before renewal and on expiry day." };

          const waState = !isApiConfigured
            ? { label: "Offline", tone: "bad" as const, note: "API URL is not connected in this preview build." }
            : gatewayStatus === "unavailable"
              ? { label: "Unavailable", tone: "warn" as const, note: "We couldn’t reach the WhatsApp service. We’ll check again while this screen is open." }
            : !notificationStatus
              ? { label: "Checking", tone: "warn" as const, note: "Checking live WhatsApp gateway status..." }
              : !notificationStatus.whatsappEnabled
                ? { label: "Disabled", tone: "bad" as const, note: "Turned off in Developer Settings." }
                : !notificationStatus.whatsAppConfigured
                  ? { label: "Not Configured", tone: "warn" as const, note: "Set the gym’s WhatsApp gateway URL and token in Developer Settings first." }
                  : notificationStatus.whatsappAutoPaused
                    ? { label: "Paused", tone: "warn" as const, note: "Automated WhatsApp reminders are currently paused." }
                    : gatewayStatus === "connected"
                      ? { label: "Connected", tone: "ok" as const, note: "The gym’s WhatsApp is linked. Receipts and reminders go only to members who have opted in." }
                      : gatewayStatus === "unavailable"
                        ? { label: "Offline", tone: "bad" as const, note: "Configured WhatsApp gateway could not be reached." }
                        : { label: "QR Scan Needed", tone: "warn" as const, note: "Open the WhatsApp Link tab to scan the pairing QR code." };

          const badgeClass = (tone: "ok" | "warn" | "bad") =>
            tone === "ok"
              ? "bg-green-100/80 border-green-200 text-status-active"
              : tone === "warn"
                ? "bg-amber-100/80 border-amber-200 text-amber-800"
                : "bg-red-100/80 border-red-200 text-status-expired";

          return (
          <section className="grid gap-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="p-1 rounded-md bg-brand-primary/10 text-brand-primary">
                  <Key size={14} />
                </span>
                <h3 className="text-[13px] font-black uppercase tracking-wider text-text-muted">Messaging providers</h3>
              </div>
              <Button type="button" variant="secondary" className="h-8 text-[11px] font-black" onClick={() => void fetchGatewayStatus()} disabled={loadingGateway}>
                {loadingGateway ? "Checking…" : "Refresh"}
              </Button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl bg-surface-raised/80 p-5 border border-border-default/60 grid gap-2 hover:border-brand-primary/20 transition-all duration-300 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-bold text-text-primary">SMS Reminders</span>
                  <span className={`rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wider border ${badgeClass(smsState.tone)}`}>
                    {smsState.label}
                  </span>
                </div>
                <p className="text-[12px] text-text-secondary leading-relaxed font-semibold mt-1">
                  {smsState.note}
                </p>
              </div>

              <div className="rounded-xl bg-surface-raised/80 p-5 border border-border-default/60 grid gap-2 hover:border-brand-primary/20 transition-all duration-300 shadow-[0_2px_8px_rgba(0,0,0,0.02)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-bold text-text-primary">WhatsApp Alerts</span>
                  <span className={`rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wider border ${badgeClass(waState.tone)}`}>
                    {waState.label}
                  </span>
                </div>
                <p className="text-[12px] text-text-secondary leading-relaxed font-semibold mt-1">
                  {waState.note}
                </p>
              </div>
            </div>
          </section>
          );
        })()}
        {isApiConfigured && trainerSettings && activeTab === "status" && (
          <WorkspaceSettingsPanel email={trainer.email} view="reminders" />
        )}
      </div>

      {/* Premium Full-Screen QR Lightbox Overlay */}
      {isQrExpanded && gatewayQrImage && createPortal(
        <div ref={qrDialogRef} role="dialog" aria-modal="true" aria-labelledby={qrDialogTitleId} tabIndex={-1} className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-black/90 p-4 backdrop-blur-md animate-fade-in">
          <div className="relative w-full max-w-lg rounded-2xl border border-white/10 bg-[#090A16] p-6 text-white shadow-2xl flex flex-col items-center">
            
            <header className="w-full flex items-center justify-between border-b border-white/10 pb-3.5 mb-5">
              <div className="flex items-center gap-2">
                <MessageCircle size={20} className="text-brand-primary-light" />
                <h3 id={qrDialogTitleId} className="text-lg font-black tracking-wide">Scan WhatsApp QR Code</h3>
              </div>
              <button
                type="button"
                aria-label="Close QR code"
                onClick={() => setIsQrExpanded(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-white/70 hover:text-white transition-all cursor-pointer"
                title="Close Expand"
              >
                <Minimize2 size={20} />
              </button>
            </header>

            <div className="relative border-2 border-brand-primary/30 rounded-2xl overflow-hidden bg-white shadow-2xl mb-5 flex items-center justify-center p-3" style={{ width: '380px', height: '380px', maxWidth: '100%' }}>
              <img src={gatewayQrImage} alt="Private WhatsApp pairing QR code" className="h-full w-full rounded-lg object-contain" referrerPolicy="no-referrer" />
            </div>


            <div className="flex flex-col gap-3.5 w-full">
              <div className="flex items-center justify-between border-t border-b border-white/5 py-2.5 px-1">
                <span className="text-[12px] font-bold text-white/50">WhatsApp Status</span>
                <span className={`text-[11px] font-black uppercase tracking-wider border rounded-full px-2.5 py-0.5 ${
                  gatewayStatus === "connected" 
                    ? "bg-green-500/10 border-green-500/20 text-green-400" 
                    : "bg-blue-500/10 border-blue-500/20 text-blue-400 animate-pulse"
                }`}>
                  {gatewayStatus === "connected" ? "Linked & Active" : "Ready to Link"}
                </span>
              </div>

              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="flex-1 bg-white/5 border border-white/10 text-white hover:bg-white/10 cursor-pointer text-[12px] font-bold"
                  onClick={() => {
                    void fetchGatewayStatus();
                  }}
                >
                  Refresh QR
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="flex-1 bg-brand-primary/10 border border-brand-primary/20 text-brand-primary-light hover:bg-brand-primary/20 cursor-pointer text-[12px] font-bold"
                  onClick={() => setIsQrExpanded(false)}
                >
                  Done
                </Button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </Modal>
  );
}
