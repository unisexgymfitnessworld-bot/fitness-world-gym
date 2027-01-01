import { useLayoutEffect } from "react";

let lockCount = 0;
let releaseBody: (() => void) | undefined;

/** Share one lock across drawers and dialogs, including nested overlays. */
export function acquireScrollLock(): () => void {
  const body = document.body;
  if (lockCount++ === 0) {
    const scrollY = window.scrollY;
    const scrollX = window.scrollX;
    const properties = ["overflow", "position", "top", "left", "right", "overscrollBehavior"] as const;
    const previous = Object.fromEntries(properties.map((key) => [key, body.style[key]])) as Record<typeof properties[number], string>;
    Object.assign(body.style, { overflow: "hidden", position: "fixed", top: `-${scrollY}px`, left: "0", right: "0", overscrollBehavior: "contain" });
    releaseBody = () => {
      for (const key of properties) body.style[key] = previous[key];
      window.scrollTo(scrollX, scrollY);
    };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--lockCount === 0) {
      const restore = releaseBody;
      releaseBody = undefined;
      restore?.();
    }
  };
}

export function useScrollLock(locked: boolean): void {
  useLayoutEffect(() => {
    if (locked) return acquireScrollLock();
  }, [locked]);
}
