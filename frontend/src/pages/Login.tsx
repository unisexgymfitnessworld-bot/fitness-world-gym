import { useState } from "react";
import { ArrowRight, CalendarCheck2, CheckCircle2, CreditCard, Download, Eye, EyeOff, Loader2, Share2, ShieldCheck, Smartphone, UsersRound } from "lucide-react";
import { motion } from "motion/react";
import { friendlyAuthError } from "../lib/authMessages";
import { useAuth } from "../hooks/useAuth";
import { usePwaInstall } from "../hooks/usePwaInstall";
import { isDemoMode } from "../lib/supabase";

export function Login() {
  const { signIn, sendPasswordReset, verifyRecoveryCode, clearError, loading, error } = useAuth();
  const { canInstall, install, isIos, isMacSafari, isStandalone } = usePwaInstall();
  const [mode, setMode] = useState<"signin" | "forgot" | "verify_reset">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [installStatus, setInstallStatus] = useState<"idle" | "installed" | "dismissed">("idle");
  const [slowSignIn, setSlowSignIn] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mode === "forgot") {
      void submitPasswordReset();
      return;
    }
    if (mode === "verify_reset") {
      void submitVerifyReset();
      return;
    }
    // Show connection warning hint after 8s if sign-in is slow (Supabase cold start)
    const slowTimer = window.setTimeout(() => setSlowSignIn(true), 8000);
    void signIn({ email, password }).finally(() => {
      window.clearTimeout(slowTimer);
      setSlowSignIn(false);
    });
  }

  async function submitPasswordReset(): Promise<void> {
    const targetEmail = (resetEmail || email).trim();
    setResetLoading(true);
    setResetError(null);
    setResetNotice(null);
    try {
      await sendPasswordReset(targetEmail);
      setMode("verify_reset");
      setResetNotice(`Security code sent to ${targetEmail}. Enter the code and your new password below.`);
    } catch (caught) {
      setResetError(friendlyAuthError(caught));
    } finally {
      setResetLoading(false);
    }
  }

  async function submitVerifyReset(): Promise<void> {
    const targetEmail = (resetEmail || email).trim();
    if (newPassword !== confirmPassword) {
      setResetError("Passwords do not match");
      return;
    }
    setResetLoading(true);
    setResetError(null);
    setResetNotice(null);
    try {
      await verifyRecoveryCode(targetEmail, code, newPassword);
      setResetNotice("Password reset successfully! Please sign in with your new password.");
      setMode("signin");
      setCode("");
      setNewPassword("");
      setConfirmPassword("");
      setPassword("");
    } catch (caught) {
      setResetError(friendlyAuthError(caught));
    } finally {
      setResetLoading(false);
    }
  }

  function switchMode(nextMode: "signin" | "forgot" | "verify_reset"): void {
    setMode(nextMode);
    clearError();
    setResetError(null);
    setResetNotice(null);
    if (nextMode === "forgot" && !resetEmail) {
      setResetEmail(email);
    }
  }

  async function installApp(): Promise<void> {
    const accepted = await install();
    setInstallStatus(accepted ? "installed" : "dismissed");
  }

  return (
    <main id="main-content" tabIndex={-1} className="login-shell studio-shell relative min-h-screen overflow-hidden px-3 py-3 sm:px-6 lg:px-8 lg:py-6">
      <section className="login-section relative mx-auto grid w-full max-w-[1040px] content-center">
        <motion.div
          className="login-card studio-card grid overflow-hidden rounded-[var(--radius-panel)] lg:grid-cols-[minmax(0,1fr)_400px]"
          initial={{ opacity: 0, scale: 0.96, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
        >
          {/* Branded welcome panel */}
          <div className="login-welcome order-1 relative overflow-hidden lg:order-1">
            <div className="login-brand-sign">
              <img src="/brand/fitness-world-banner.jpeg" alt="Fitness World gym exterior" decoding="async" />
            </div>
            <div className="login-welcome-content">
              <div className="login-welcome-copy">
                <div className="login-workspace-label">
                  <img src="/brand/fitness-world-logo-tight.png" alt="Fitness World logo" />
                  <p className="text-xs font-bold uppercase tracking-[.16em] text-brand-primary">Trainer workspace</p>
                </div>
                <h1 className="mt-1 text-3xl font-black leading-tight text-text-primary lg:text-5xl">Welcome to Fitness World.</h1>
                <p className="mt-2 text-sm font-medium leading-6 text-text-secondary">Manage members, payments and visits in one place.</p>
              </div>
              <img className="login-trainer-art" src="/brand/trainer-real.png" alt="" decoding="async" />
              <div className="login-promo-facts" aria-label="Workspace tools">
                <div><UsersRound size={16} /><span>Members</span></div>
                <div><CreditCard size={16} /><span>Payments</span></div>
                <div><CalendarCheck2 size={16} /><span>Visits</span></div>
              </div>
            </div>
          </div>

          {/* Right Form Panel */}
          <motion.form
            className="login-form order-2 grid content-center gap-3 bg-brand-white p-5 sm:p-6 lg:gap-5 lg:p-10"
            onSubmit={submit}
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.22, delay: 0.04, ease: "easeOut" }}
          >
            <div className="grid gap-4 lg:gap-5">
              <div className="login-form-logo grid h-24 w-24 place-items-center overflow-hidden rounded-full border border-border-default bg-brand-white shadow-sm lg:h-28 lg:w-28">
                <img className="safe-logo-img h-full w-full object-contain p-2 rounded-full" src="/brand/fitness-world-logo-tight.png" alt="Fitness World logo" />
              </div>
              <div>
                <h2 className="text-[28px] font-black leading-tight text-text-primary lg:text-[32px]">
                  {mode === "signin" ? "Sign in" : mode === "forgot" ? "Reset password" : "Enter code"}
                </h2>
                <p className="mt-1.5 text-[14px] font-semibold text-text-secondary lg:mt-2 lg:text-[15px]">
                  {mode === "signin" 
                    ? "Open the Fitness World trainer workspace." 
                    : mode === "forgot" 
                    ? "Send a secure reset code to a trainer email." 
                    : "Enter the security code and choose a new password."}
                </p>
              </div>
            </div>

            {isDemoMode ? (
              <p role="status" className="rounded-[var(--radius-card)] border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] font-semibold leading-5 text-amber-900">
                Preview mode is on. Sample records are for trying the workflow and are not saved to a gym account.
              </p>
            ) : null}

            {mode !== "verify_reset" ? (
              <label className="grid gap-1.5 lg:gap-2">
                <span className="text-[12px] font-bold uppercase tracking-wider text-text-muted">Email</span>
                <input
                  className="studio-input min-h-12 rounded-[var(--radius-card)] px-4 text-[16px] font-semibold lg:min-h-14"
                  value={mode === "signin" ? email : resetEmail}
                  onChange={(event) => {
                    if (mode === "signin") {
                      setEmail(event.target.value);
                    } else {
                      setResetEmail(event.target.value);
                    }
                  }}
                  autoComplete="email"
                  placeholder="trainer@fitnessworld.in"
                />
              </label>
            ) : (
              <div className="flex items-center justify-between rounded-[var(--radius-card)] border border-border-default bg-surface-raised px-4 py-2 text-[14px] font-semibold text-text-secondary">
                <span>Sending to: <strong>{resetEmail || email}</strong></span>
                <button
                  type="button"
                  className="text-brand-primary font-bold hover:underline"
                  onClick={() => switchMode("forgot")}
                >
                  Change
                </button>
              </div>
            )}

            {mode === "verify_reset" ? (
              <>
                <label className="grid gap-1.5 lg:gap-2">
                  <span className="text-[12px] font-bold uppercase tracking-wider text-text-muted">Security code</span>
                  <input
                    className="studio-input min-h-12 rounded-[var(--radius-card)] px-4 text-[16px] font-semibold lg:min-h-14"
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 10))}
                    placeholder="Enter the code from your email"
                    maxLength={10}
                    autoFocus
                  />
                </label>

                <label className="grid gap-1.5 lg:gap-2">
                  <span className="text-[12px] font-bold uppercase tracking-wider text-text-muted">New Password</span>
                  <div className="relative w-full">
                    <input
                      className="studio-input min-h-12 w-full rounded-[var(--radius-card)] pl-4 pr-12 text-[16px] font-semibold lg:min-h-14"
                      type={showNewPassword ? "text" : "password"}
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      placeholder="At least 12 characters"
                    />
                    <button
                      type="button"
                      className="focus-ring absolute right-1 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/5 hover:text-text-primary"
                      onClick={() => setShowNewPassword(!showNewPassword)}
                      aria-label={showNewPassword ? "Hide password" : "Show password"}
                    >
                      {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </label>

                <label className="grid gap-1.5 lg:gap-2">
                  <span className="text-[12px] font-bold uppercase tracking-wider text-text-muted">Confirm Password</span>
                  <div className="relative w-full">
                    <input
                      className="studio-input min-h-12 w-full rounded-[var(--radius-card)] pl-4 pr-12 text-[16px] font-semibold lg:min-h-14"
                      type={showConfirmPassword ? "text" : "password"}
                      value={confirmPassword}
                      onChange={(event) => setConfirmPassword(event.target.value)}
                      placeholder="Re-enter new password"
                    />
                    <button
                      type="button"
                      className="focus-ring absolute right-1 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/5 hover:text-text-primary"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      aria-label={showConfirmPassword ? "Hide password" : "Show password"}
                    >
                      {showConfirmPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </label>
              </>
            ) : null}

            {mode === "signin" ? (
              <label className="grid gap-1.5 lg:gap-2">
                <span className="text-[12px] font-bold uppercase tracking-wider text-text-muted">Password</span>
                <div className="relative w-full">
                  <input
                    className="studio-input min-h-12 w-full rounded-[var(--radius-card)] pl-4 pr-12 text-[16px] font-semibold lg:min-h-14"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    placeholder="Enter password"
                  />
                  <button
                    type="button"
                    className="focus-ring absolute right-1 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-black/5 hover:text-text-primary"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>
            ) : null}

            {mode === "signin" ? (
              <div className="-mt-2 flex justify-end">
                <button
                  type="button"
                  className="text-[13px] font-black text-brand-primary transition hover:text-brand-primary-hover"
                  onClick={() => switchMode("forgot")}
                >
                  Forgot password?
                </button>
              </div>
            ) : null}

            {(mode === "signin" ? error : resetError) ? (
              <motion.p
                className="rounded-[var(--radius-card)] border border-red-100 bg-red-50 px-4 py-3 text-[14px] font-semibold text-status-expired"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
              >
                {mode === "signin" ? error : resetError}
              </motion.p>
            ) : null}

            {resetNotice ? (
              <motion.p
                className="rounded-[var(--radius-card)] border border-green-100 bg-green-50 px-4 py-3 text-[14px] font-semibold text-status-active"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
              >
                {resetNotice}
              </motion.p>
            ) : null}

            <motion.button
              type="submit"
              disabled={mode === "signin" ? loading : resetLoading}
              className="focus-ring inline-flex min-h-12 w-full items-center justify-center gap-3 rounded-[var(--radius-card)] bg-gradient-to-r from-brand-primary to-[#F0447D] px-5 py-3 text-[16px] font-black text-brand-white shadow-[0_14px_34px_rgba(232,23,93,0.26)] transition-all hover:-translate-y-0.5 hover:shadow-[0_18px_40px_rgba(232,23,93,0.32)] disabled:cursor-not-allowed disabled:opacity-60 lg:min-h-14"
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
            >
              {(mode === "signin" ? loading : resetLoading) ? (
                <>
                  <Loader2 size={20} className="animate-spin" />
                  {mode === "signin" ? "Signing In" : mode === "forgot" ? "Sending Code" : "Saving Password"}
                </>
              ) : mode === "forgot" ? (
                <>
                  Send Code
                  <ArrowRight size={20} />
                </>
              ) : mode === "verify_reset" ? (
                <>
                  Save New Password
                  <ArrowRight size={20} />
                </>
              ) : (
                <>
                  Open Trainer Desk
                  <ArrowRight size={20} />
                </>
              )}
            </motion.button>

            {mode === "signin" && loading && slowSignIn && (
              <motion.p
                className="rounded-[var(--radius-card)] border border-amber-100 bg-amber-50 px-4 py-3 text-[13px] font-semibold text-amber-700"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
              >
                ⏳ Optimizing secure connection — please hold on, this might take a moment...
              </motion.p>
            )}

            {mode === "forgot" ? (
              <button
                type="button"
                className="text-center text-[13px] font-black text-text-secondary transition hover:text-brand-primary"
                onClick={() => switchMode("signin")}
              >
                Back to sign in
              </button>
            ) : null}

            {mode === "verify_reset" ? (
              <div className="flex justify-between items-center text-[13px] font-black">
                <button
                  type="button"
                  className="text-text-secondary transition hover:text-brand-primary"
                  onClick={() => switchMode("forgot")}
                >
                  Resend Code
                </button>
                <button
                  type="button"
                  className="text-text-secondary transition hover:text-brand-primary"
                  onClick={() => switchMode("signin")}
                >
                  Back to sign in
                </button>
              </div>
            ) : null}

            <div className="flex items-center gap-2 text-[12px] font-semibold text-text-muted lg:text-[13px]">
              <ShieldCheck size={16} className="text-status-active" />
              Secure trainer access for shared gym data.
            </div>

            <AppInstallPanel
              canInstall={canInstall}
              installStatus={installStatus}
              isIos={isIos}
              isMacSafari={isMacSafari}
              isStandalone={isStandalone}
              onInstall={() => void installApp()}
            />
          </motion.form>
        </motion.div>
      </section>
    </main>
  );
}

interface AppInstallPanelProps {
  canInstall: boolean;
  installStatus: "idle" | "installed" | "dismissed";
  isIos: boolean;
  isMacSafari: boolean;
  isStandalone: boolean;
  onInstall: () => void;
}

function AppInstallPanel(props: AppInstallPanelProps) {
  if (props.canInstall || props.isStandalone || props.installStatus === "installed") return <AppInstallDetails {...props} />;
  return <>
    <div className="login-install-desktop"><AppInstallDetails {...props} /></div>
    <details className="login-install-mobile">
      <summary><Smartphone size={17} /> Install GymOS</summary>
      <AppInstallDetails {...props} />
    </details>
  </>;
}

function AppInstallDetails({ canInstall, installStatus, isIos, isMacSafari, isStandalone, onInstall }: AppInstallPanelProps) {
  if (isStandalone || installStatus === "installed") {
    return (
      <div className="mt-2 flex items-center gap-3 rounded-[var(--radius-card)] border border-green-100 bg-green-50 px-4 py-3 text-[13px] font-bold text-status-active">
        <CheckCircle2 size={18} />
        GymOS is ready as an installed app.
      </div>
    );
  }

  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-border-default pt-4">
      <p className="text-[12px] font-bold uppercase tracking-wider text-text-muted">Mobile & Tablet App</p>
      {canInstall ? (
        <button
          type="button"
          className="focus-ring inline-flex min-h-11 items-center justify-center gap-2.5 rounded-[var(--radius-card)] border border-border-default bg-surface-raised px-4 py-2 text-[14px] font-bold text-text-primary shadow-sm transition-all hover:border-brand-primary/40 hover:bg-brand-white"
          onClick={onInstall}
        >
          <Download size={18} className="text-brand-primary" />
          Install GymOS
        </button>
      ) : isIos ? (
        <div className="rounded-[var(--radius-card)] border border-brand-primary/20 bg-surface-raised/40 p-4 shadow-sm">
          <div className="flex items-center gap-2 text-[14px] font-extrabold text-brand-primary">
            <Smartphone size={18} />
            Install on iPhone / iPad
          </div>
          <p className="mt-1.5 text-[12px] font-semibold leading-5 text-text-secondary">
            Apple iOS requires you to add web apps manually to your home screen:
          </p>
          <div className="mt-3.5 space-y-3">
            <div className="flex items-start gap-3 text-[13px]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-[11px] font-bold text-brand-primary">1</span>
              <p className="font-semibold text-text-primary leading-5">
                Tap the <span className="inline-flex items-center gap-1 rounded bg-brand-primary/5 px-1.5 py-0.5 font-bold text-brand-primary">Share <Share2 size={13} /></span> button in Safari (at the bottom or top of your screen).
              </p>
            </div>
            <div className="flex items-start gap-3 text-[13px]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-[11px] font-bold text-brand-primary">2</span>
              <p className="font-semibold text-text-primary leading-5">
                Scroll down the menu list and tap <span className="font-bold text-brand-primary">Add to Home Screen</span>.
              </p>
            </div>
            <div className="flex items-start gap-3 text-[13px]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-[11px] font-bold text-brand-primary">3</span>
              <p className="font-semibold text-text-primary leading-5">
                Tap <span className="font-bold text-brand-primary">Add</span> in the top-right corner to finish.
              </p>
            </div>
          </div>
        </div>
      ) : isMacSafari ? (
        <div className="rounded-[var(--radius-card)] border border-brand-primary/20 bg-surface-raised/40 p-4 shadow-sm">
          <div className="flex items-center gap-2 text-[14px] font-extrabold text-brand-primary">
            <Smartphone size={18} />
            Install on Mac (Safari)
          </div>
          <p className="mt-1.5 text-[12px] font-semibold leading-5 text-text-secondary">
            To install GymOS as a standalone desktop app on macOS Safari:
          </p>
          <div className="mt-3.5 space-y-3">
            <div className="flex items-start gap-3 text-[13px]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-[11px] font-bold text-brand-primary">1</span>
              <p className="font-semibold text-text-primary leading-5">
                Click the <span className="inline-flex items-center gap-1 rounded bg-brand-primary/5 px-1.5 py-0.5 font-bold text-brand-primary">Share <Share2 size={13} /></span> button in the top-right corner of Safari.
              </p>
            </div>
            <div className="flex items-start gap-3 text-[13px]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-[11px] font-bold text-brand-primary">2</span>
              <p className="font-semibold text-text-primary leading-5">
                Select <span className="font-bold text-brand-primary">Add to Dock</span> from the list.
              </p>
            </div>
            <div className="flex items-start gap-3 text-[13px]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-[11px] font-bold text-brand-primary">3</span>
              <p className="font-semibold text-text-primary leading-5">
                Click <span className="font-bold text-brand-primary">Add</span> to place the GymOS desktop app directly in your Dock!
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-[var(--radius-card)] border border-border-default bg-surface-raised px-4 py-3">
          <div className="flex items-center gap-2.5 text-[14px] font-bold text-text-primary">
            <Smartphone size={18} className="text-brand-primary" />
            Install GymOS from browser menu
          </div>
          <p className="mt-1 text-[12px] font-semibold leading-5 text-text-muted">
            Use your browser’s install or Add to Home Screen option when available.
          </p>
        </div>
      )}
      {installStatus === "dismissed" ? <p className="text-[12px] font-semibold text-text-muted">Install skipped. You can add GymOS later from the browser menu.</p> : null}
    </div>
  );
}

