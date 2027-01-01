import { useLayoutEffect, useRef } from "react";

const openDialogs: HTMLElement[] = [];
let bodyLockCount = 0;
let previousBodyOverflow = "";

const focusableSelector = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function getFocusableElements(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter((element) => {
    return (
      element.getAttribute("aria-hidden") !== "true" &&
      !element.closest('[aria-hidden="true"], [inert]') &&
      window.getComputedStyle(element).visibility !== "hidden" &&
      element.getClientRects().length > 0
    );
  });
}

interface UseDialogAccessibilityOptions {
  open: boolean;
  onClose: () => void;
  closeOnEscape?: boolean;
}

/** Keeps an open modal keyboard-accessible, supports nested dialogs, and restores focus on close. */
export function useDialogAccessibility<T extends HTMLElement = HTMLElement>({ open, onClose, closeOnEscape = true }: UseDialogAccessibilityOptions) {
  const dialogRef = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  const closeOnEscapeRef = useRef(closeOnEscape);
  onCloseRef.current = onClose;
  closeOnEscapeRef.current = closeOnEscape;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;

    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openDialogs.push(dialog);

    if (bodyLockCount === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    bodyLockCount += 1;
    const initialFocus = getFocusableElements(dialog)[0] ?? dialog;
    initialFocus.focus({ preventScroll: true });

    function handleKeyDown(event: KeyboardEvent): void {
      if (openDialogs.at(-1) !== dialog) return;

      if (event.key === "Escape" && closeOnEscapeRef.current) {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") return;
      const focusable = getFocusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const dialogIndex = openDialogs.lastIndexOf(dialog);
      if (dialogIndex >= 0) openDialogs.splice(dialogIndex, 1);
      bodyLockCount = Math.max(0, bodyLockCount - 1);
      if (bodyLockCount === 0) document.body.style.overflow = previousBodyOverflow;
      window.requestAnimationFrame(() => {
        const topDialog = openDialogs.at(-1);
        if (topDialog) {
          if (previouslyFocused?.isConnected && topDialog.contains(previouslyFocused)) {
            previouslyFocused.focus({ preventScroll: true });
          } else {
            topDialog.focus({ preventScroll: true });
          }
          return;
        }

        if (previouslyFocused?.isConnected && previouslyFocused !== document.body && previouslyFocused !== document.documentElement) {
          previouslyFocused.focus({ preventScroll: true });
        } else {
          document.getElementById("main-content")?.focus({ preventScroll: true });
        }
      });
    };
  }, [open]);

  return dialogRef;
}
