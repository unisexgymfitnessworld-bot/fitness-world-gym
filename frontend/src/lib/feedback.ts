export type HapticMoment = "tap" | "success" | "error";

export function haptic(moment: HapticMoment = "tap"): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  const duration = moment === "success" ? [12, 24, 18] : moment === "error" ? [32] : [8];
  navigator.vibrate(duration);
}
