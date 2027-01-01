import { AlertTriangle } from "lucide-react";
import { motion } from "motion/react";
import { useRef, useState } from "react";
import { Button } from "./Button";
import { Modal } from "./Modal";

interface ConfirmModalProps {
  open: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "success";
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmText = "Confirm",
  cancelText = "Cancel",
  variant = "danger",
  onConfirm,
  onClose,
}: ConfirmModalProps) {
  const [shake, setShake] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const confirmationInFlight = useRef(false);

  async function handleConfirm(): Promise<void> {
    if (confirmationInFlight.current) return;
    confirmationInFlight.current = true;
    setConfirming(true);
    setShake(true);
    try {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 220));
      setShake(false);
      await onConfirm();
    } finally {
      confirmationInFlight.current = false;
      setConfirming(false);
    }
  }

  const isSuccess = variant === "success";

  return (
    <Modal open={open} title={title} onClose={onClose} closeDisabled={confirming}>
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-4">
          <div className={`grid h-12 w-12 shrink-0 place-items-center rounded-full ${isSuccess ? "bg-emerald-50 text-status-active" : "bg-red-50 text-status-expired"}`}>
            <AlertTriangle size={24} />
          </div>
          <div>
            <p className="text-[15px] font-semibold leading-relaxed text-text-secondary">{message}</p>
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose} disabled={confirming}>
            {cancelText}
          </Button>
          <motion.div animate={shake ? { x: [-4, 4, -4, 4, 0] } : {}} transition={{ duration: 0.4 }}>
            <Button
              className={isSuccess ? "!bg-status-active !text-brand-white hover:!bg-emerald-700" : "!bg-status-expired !text-brand-white hover:!bg-red-700"}
              onClick={() => void handleConfirm()}
              disabled={confirming}
            >
              {confirming ? "Working…" : confirmText}
            </Button>
          </motion.div>
        </div>
      </div>
    </Modal>
  );
}
