import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, type ReactNode } from "react";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import { Button } from "./Button";

interface ModalProps {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  closeDisabled?: boolean;
}

export function Modal({ open, title, children, onClose, closeDisabled = false }: ModalProps) {
  const titleId = useId();
  const dialogRef = useDialogAccessibility({ open, onClose, closeOnEscape: !closeDisabled });

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-50 grid place-items-center bg-brand-dark/60 px-2 py-2 backdrop-blur-md sm:px-4 sm:py-8"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <motion.section
            ref={dialogRef}
            aria-modal="true"
            role="dialog"
            aria-labelledby={titleId}
            tabIndex={-1}
            className="flex max-h-[calc(100dvh-16px)] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-panel)] bg-brand-white shadow-[0_32px_80px_rgba(26,26,46,0.18)] sm:max-h-[calc(100dvh-48px)]"
            initial={{ scale: 0.92, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.92, opacity: 0, y: 20 }}
            transition={{ type: "spring", stiffness: 300, damping: 28 }}
          >
            <div className="relative flex items-center justify-between border-b border-border-default px-6 py-4">
              <div className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-brand-primary via-[#F0447D] to-transparent" />
              <h2 id={titleId} className="text-[22px] font-bold text-text-primary">{title}</h2>
              <Button aria-label={`Close ${title}`} variant="icon" onClick={onClose} disabled={closeDisabled}>
                <X size={20} />
              </Button>
            </div>
            <div className="settings-body min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6 scrollbar-soft">{children}</div>
          </motion.section>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
