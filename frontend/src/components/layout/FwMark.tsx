interface FwMarkProps {
  compact?: boolean;
  tone?: "light" | "dark";
}

export function FwMark({ compact = false, tone = "light" }: FwMarkProps) {
  const isDark = tone === "dark";
  return (
    <div className="flex items-center gap-3">
      <div className={`grid h-12 w-12 place-items-center overflow-hidden rounded-full bg-brand-white p-1 shadow-sm ring-1 ${isDark ? "ring-white/20" : "ring-border-default"}`}>
        <img className="h-full w-full object-contain rounded-full" src="/brand/fitness-world-logo-tight.png" alt="Fitness World logo" />
      </div>
      {compact ? null : (
        <div className="leading-tight">
          <p className={`text-[20px] font-black tracking-tight ${isDark ? "text-brand-white" : "text-text-primary"}`}>FITNESS WORLD</p>
          <p className={`text-[13px] font-semibold ${isDark ? "text-white/70" : "text-text-muted"}`}>Unisex Gym</p>
        </div>
      )}
    </div>
  );
}
