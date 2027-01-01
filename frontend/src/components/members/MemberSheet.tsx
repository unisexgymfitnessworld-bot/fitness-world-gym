import { AlertTriangle, Camera, Loader2, Save, Upload, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useMemo, useState, useRef } from "react";
import { useDialogAccessibility } from "../../hooks/useDialogAccessibility";
import { compressImage } from "../../lib/imageCompression";
import { useForm } from "react-hook-form";
import { getMemberPendingAmount, splitAmountForCouple } from "../../lib/analytics";
import { calculateBmi, calculateDueDate, createPlanDueSummary, formatDisplayDate, getPlanDurationLabel, normalizePaymentAmounts, normalizePhone, todayISO } from "../../lib/utils";
import { memberInputSchema, type MemberInputValues } from "../../lib/validations";
import { genderOptions, goalOptions, paymentMethodOptions, paymentOptions, planOptions, trainingTypeOptions, type Gender, type Goal, type Member, type MemberInput, type PaymentMethod } from "../../types";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

interface MemberSheetProps {
  open: boolean;
  member: Member | null;
  onClose: () => void;
  onSave: (input: MemberInput | MemberInput[], memberId?: string, signupId?: string) => Promise<void>;
}

interface CouplePartnerValues {
  partnerName: string;
  partnerPhone: string;
  partnerEmail: string;
  partnerAge: number;
  partnerGender: Gender;
  partnerJoinDate: string;
  partnerWeightKg: number;
  partnerHeightCm: number;
  partnerGoal: Goal;
  partnerGoalOther?: string;
  partnerHealthProblem?: string;
  partnerSpecialInstruction?: string;
  partnerWarmupExercises?: string;
  partnerFlexibilityTraining?: string;
  partnerCardioTraining?: string;
  partnerAddress: string;
  partnerSmsReminderOptIn: boolean;
  partnerWhatsappReminderOptIn: boolean;
  partnerWhatsappReceiptOptIn: boolean;
  partnerSmsReceiptOptIn: boolean;
  partnerEmailReceiptOptIn: boolean;
}

type MemberSheetValues = MemberInputValues & CouplePartnerValues;

const fieldNames = [
  "name",
  "phone",
  "email",
  "age",
  "gender",
  "joinDate",
  "weightKg",
  "heightCm",
  "goal",
  "goalOther",
  "healthProblem",
  "specialInstruction",
  "warmupExercises",
  "flexibilityTraining",
  "cardioTraining",
  "planType",
  "membershipStart",
  "membershipDue",
  "feesAmount",
  "paymentStatus",
  "initialPaymentMethod",
  "avatar",
  "trainingType",
  "address",
  "partialPaidAmount",
  "balanceAmount",
  "smsReminderOptIn",
  "whatsappReminderOptIn",
  "whatsappReceiptOptIn",
  "smsReceiptOptIn",
  "emailReceiptOptIn",
] as const satisfies readonly (keyof MemberInputValues)[];

const partnerDefaults = {
  partnerName: "",
  partnerPhone: "",
  partnerEmail: "",
  partnerAge: 18,
  partnerGender: "Female",
  partnerJoinDate: todayISO(),
  partnerWeightKg: 70,
  partnerHeightCm: 170,
  partnerGoal: "General Fitness",
  partnerGoalOther: "",
  partnerHealthProblem: "",
  partnerSpecialInstruction: "",
  partnerWarmupExercises: "",
  partnerFlexibilityTraining: "",
  partnerCardioTraining: "",
  partnerAddress: "",
  partnerSmsReminderOptIn: false,
  partnerWhatsappReminderOptIn: false,
  partnerWhatsappReceiptOptIn: false,
  partnerSmsReceiptOptIn: false,
  partnerEmailReceiptOptIn: false,
} as const satisfies CouplePartnerValues;

const partnerErrorFieldMap = {
  name: "partnerName",
  phone: "partnerPhone",
  email: "partnerEmail",
  age: "partnerAge",
  gender: "partnerGender",
  joinDate: "partnerJoinDate",
  weightKg: "partnerWeightKg",
  heightCm: "partnerHeightCm",
  goal: "partnerGoal",
  goalOther: "partnerGoalOther",
  healthProblem: "partnerHealthProblem",
  specialInstruction: "partnerSpecialInstruction",
  warmupExercises: "partnerWarmupExercises",
  flexibilityTraining: "partnerFlexibilityTraining",
  cardioTraining: "partnerCardioTraining",
  address: "partnerAddress",
} as const satisfies Partial<Record<keyof MemberInputValues, keyof MemberSheetValues>>;

function isMemberInputField(value: PropertyKey): value is keyof MemberInputValues {
  return typeof value === "string" && fieldNames.includes(value as keyof MemberInputValues);
}

function isPartnerMappedField(value: keyof MemberInputValues): value is keyof typeof partnerErrorFieldMap {
  return value in partnerErrorFieldMap;
}

function partnerDefaultValues(): CouplePartnerValues {
  return {
    ...partnerDefaults,
    partnerJoinDate: todayISO(),
  };
}

function defaults(member: Member | null): MemberSheetValues {
  const defaultFees = member?.feesAmount ?? 1800;
  let defaultPartial = member?.partialPaidAmount ?? 0;
  let defaultBalance = member ? getMemberPendingAmount(member) : 0;

  if (member) {
    defaultPartial = member.partialPaidAmount;
    defaultBalance = getMemberPendingAmount(member);
  } else {
    // defaults for new member (which is Pending)
    defaultPartial = 0;
    defaultBalance = defaultFees;
  }

  return {
    name: member?.name ?? "",
    phone: member?.phone ?? "",
    email: member?.email ?? "",
    age: member?.age ?? 18,
    gender: member?.gender ?? "Male",
    joinDate: member?.joinDate ?? todayISO(),
    weightKg: member?.weightKg ?? 70,
    heightCm: member?.heightCm ?? 170,
    goal: member?.goal ?? "General Fitness",
    goalOther: member?.goalOther ?? "",
    healthProblem: member?.healthProblem ?? "",
    specialInstruction: member?.specialInstruction ?? "",
    warmupExercises: member?.warmupExercises ?? "",
    flexibilityTraining: member?.flexibilityTraining ?? "",
    cardioTraining: member?.cardioTraining ?? "",
    planType: member?.planType ?? "1 Month",
    membershipStart: member?.membershipStart ?? todayISO(),
    membershipDue: member?.membershipDue ?? calculateDueDate(todayISO(), "1 Month"),
    feesAmount: defaultFees,
    paymentStatus: member?.paymentStatus ?? "Pending",
    initialPaymentMethod: "Cash",
    avatar: member?.avatar ?? "",
    trainingType: member?.trainingType ?? "General",
    address: member?.address ?? "",
    partialPaidAmount: defaultPartial,
    balanceAmount: defaultBalance,
    smsReminderOptIn: member?.smsReminderOptIn ?? false,
    whatsappReminderOptIn: member?.whatsappReminderOptIn ?? false,
    whatsappReceiptOptIn: member?.whatsappReceiptOptIn ?? false,
    smsReceiptOptIn: false,
    emailReceiptOptIn: false,
    ...partnerDefaultValues(),
  };
}

function valuesToMemberInput(values: MemberSheetValues): MemberInput {
  const membershipDue = values.planType === "Custom" ? values.membershipDue : calculateDueDate(values.membershipStart, values.planType);

  return {
    name: values.name,
    phone: normalizePhone(values.phone),
    email: values.email?.trim().toLowerCase() ?? "",
    age: values.age,
    gender: values.gender,
    joinDate: values.joinDate,
    weightKg: values.weightKg,
    heightCm: values.heightCm,
    goal: values.goal,
    goalOther: values.goalOther,
    healthProblem: values.healthProblem,
    specialInstruction: values.specialInstruction,
    warmupExercises: values.warmupExercises,
    flexibilityTraining: values.flexibilityTraining,
    cardioTraining: values.cardioTraining,
    planType: values.planType,
    membershipStart: values.membershipStart,
    membershipDue,
    feesAmount: values.feesAmount,
    paymentStatus: values.paymentStatus,
    initialPaymentMethod: values.initialPaymentMethod as PaymentMethod,
    avatar: values.avatar,
    trainingType: values.trainingType,
    address: values.address,
    partialPaidAmount: values.partialPaidAmount,
    balanceAmount: values.balanceAmount,
    smsReminderOptIn: values.smsReminderOptIn,
    whatsappReminderOptIn: values.whatsappReminderOptIn,
    whatsappReceiptOptIn: values.whatsappReceiptOptIn,
    smsReceiptOptIn: false,
    emailReceiptOptIn: false,
  };
}

function partnerToMemberInput(values: MemberSheetValues, shared: MemberInput): MemberInput {
  return {
    ...shared,
    name: values.partnerName,
    phone: normalizePhone(values.partnerPhone),
    email: values.partnerEmail?.trim().toLowerCase() ?? "",
    age: values.partnerAge,
    gender: values.partnerGender,
    joinDate: values.partnerJoinDate,
    weightKg: values.partnerWeightKg,
    heightCm: values.partnerHeightCm,
    goal: values.partnerGoal,
    goalOther: values.partnerGoalOther,
    healthProblem: values.partnerHealthProblem,
    specialInstruction: values.partnerSpecialInstruction,
    warmupExercises: values.partnerWarmupExercises,
    flexibilityTraining: values.partnerFlexibilityTraining,
    cardioTraining: values.partnerCardioTraining,
    avatar: "",
    trainingType: "Couple",
    address: values.partnerAddress,
    smsReminderOptIn: values.partnerSmsReminderOptIn,
    whatsappReminderOptIn: values.partnerWhatsappReminderOptIn,
    whatsappReceiptOptIn: values.partnerWhatsappReceiptOptIn,
    smsReceiptOptIn: false,
    emailReceiptOptIn: false,
  };
}

function applyCouplePaymentSplit(input: MemberInput, index: 0 | 1): MemberInput {
  const [firstFees, secondFees] = splitAmountForCouple(input.feesAmount);
  const [firstPartial, secondPartial] = splitAmountForCouple(input.partialPaidAmount);
  const feesAmount = index === 0 ? firstFees : secondFees;
  const partialPaidAmount = index === 0 ? firstPartial : secondPartial;
  const normalizedPayment = normalizePaymentAmounts(feesAmount, input.paymentStatus, partialPaidAmount);

  return {
    ...input,
    feesAmount,
    ...normalizedPayment,
  };
}

function Section({ title, children, delay = 0 }: { title: string; children: React.ReactNode; delay?: number }) {
  return (
    <motion.section
      className="grid gap-3 border-b border-border-default px-4 py-4 last:border-b-0 lg:gap-4 lg:px-6 lg:py-6"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay }}
    >
      <div className="flex items-center gap-3">
        <span className="h-6 w-1 rounded-full bg-gradient-to-b from-brand-primary to-[#F0447D]" />
        <h3 className="text-[16px] font-bold text-text-primary lg:text-[17px]">{title}</h3>
      </div>
      {children}
    </motion.section>
  );
}

export function MemberSheet({ open, member, onClose, onSave }: MemberSheetProps) {
  const [showCloseWarning, setShowCloseWarning] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const memberSaveInFlight = useRef(false);
  const signupRequest = useRef<string | null>(null);
  const openedForm = useRef<string | null>(null);

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      try {
        const compressed = await compressImage(file);
        setValue("avatar", compressed, { shouldDirty: true });
      } catch (err) {
        console.error("Image compression failed:", err);
        const reader = new FileReader();
        reader.onloadend = () => {
          setValue("avatar", reader.result as string, { shouldDirty: true });
        };
        reader.readAsDataURL(file);
      }
    }
  };

  const initialValues = useMemo(() => defaults(member), [member]);
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    setError,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<MemberSheetValues>({
    defaultValues: initialValues,
  });
  const dialogTitleId = useId();
  const dialogRef = useDialogAccessibility({ open, onClose, closeOnEscape: !isSubmitting });

  useEffect(() => {
    if (!open) {
      openedForm.current = null;
      signupRequest.current = null;
      return;
    }
    const formKey = member?.id ?? "new";
    if (openedForm.current === formKey) return;
    openedForm.current = formKey;
    reset(initialValues);
    setShowCloseWarning(false);
  }, [initialValues, member?.id, reset, open]);

  const weight = watch("weightKg");
  const height = watch("heightCm");
  const planType = watch("planType");
  const membershipStart = watch("membershipStart");
  const membershipDue = watch("membershipDue");
  const goal = watch("goal");
  const trainingType = watch("trainingType");
  const feesAmount = watch("feesAmount") || 0;
  const paymentStatus = watch("paymentStatus");
  const partialPaidAmount = watch("partialPaidAmount") || 0;
  const partnerGoal = watch("partnerGoal");
  const partnerWeight = watch("partnerWeightKg");
  const partnerHeight = watch("partnerHeightCm");
  const bmi = calculateBmi(Number(weight), Number(height));
  const partnerBmi = calculateBmi(Number(partnerWeight), Number(partnerHeight));
  const isNewCouple = !member && trainingType === "Couple";
  const planDueSummary = createPlanDueSummary(membershipStart, planType, membershipDue);
  const isCustomPlan = planType === "Custom";

  useEffect(() => {
    if (!member && planType !== "Custom" && membershipStart) {
      const nextDue = calculateDueDate(membershipStart, planType);
      if (membershipDue !== nextDue) {
        setValue("membershipDue", nextDue, { shouldDirty: true });
      }
    }
  }, [member, membershipDue, membershipStart, planType, setValue]);

  useEffect(() => {
    if (member) return;
    if (paymentStatus === "Paid") {
      if (watch("partialPaidAmount") !== feesAmount) setValue("partialPaidAmount", feesAmount, { shouldDirty: true });
      if (watch("balanceAmount") !== 0) setValue("balanceAmount", 0, { shouldDirty: true });
    } else if (paymentStatus === "Pending") {
      if (watch("partialPaidAmount") !== 0) setValue("partialPaidAmount", 0, { shouldDirty: true });
      if (watch("balanceAmount") !== feesAmount) setValue("balanceAmount", feesAmount, { shouldDirty: true });
    } else if (paymentStatus === "Partially Paid") {
      const bal = Math.max(0, feesAmount - partialPaidAmount);
      if (watch("balanceAmount") !== bal) setValue("balanceAmount", bal, { shouldDirty: true });
    }
  }, [member, paymentStatus, feesAmount, partialPaidAmount, setValue, watch]);

  function requestClose(): void {
    if (isDirty) {
      setShowCloseWarning(true);
      return;
    }
    onClose();
  }

  async function submit(values: MemberSheetValues): Promise<void> {
    const parsed = memberInputSchema.safeParse(valuesToMemberInput(values));
    if (!parsed.success) {
      parsed.error.issues.forEach((issue) => {
        const key = issue.path[0];
        if (key !== undefined && isMemberInputField(key)) {
          setError(key, { type: "manual", message: issue.message });
        }
      });
      return;
    }

    async function saveOnce(input: MemberInput | MemberInput[], memberId?: string): Promise<boolean> {
      if (memberSaveInFlight.current) return false;
      memberSaveInFlight.current = true;
      try {
        if (!memberId) signupRequest.current ??= crypto.randomUUID();
        await onSave(input, memberId, memberId ? undefined : signupRequest.current ?? undefined);
        signupRequest.current = null;
        return true;
      } catch {
        return false;
      } finally {
        memberSaveInFlight.current = false;
      }
    }

    if (isNewCouple) {
      const partnerInput = partnerToMemberInput(values, parsed.data);
      const parsedPartner = memberInputSchema.safeParse(partnerInput);
      if (!parsedPartner.success) {
        parsedPartner.error.issues.forEach((issue) => {
          const key = issue.path[0];
          if (key !== undefined && isMemberInputField(key)) {
            if (isPartnerMappedField(key)) {
              const partnerKey = partnerErrorFieldMap[key];
              setError(partnerKey, { type: "manual", message: issue.message });
            }
          }
        });
        return;
      }

      const saved = await saveOnce([applyCouplePaymentSplit(parsed.data, 0), applyCouplePaymentSplit(parsedPartner.data, 1)]);
      if (!saved) return;
      reset(defaults(null));
      onClose();
      return;
    }

    const saved = await saveOnce(parsed.data, member?.id);
    if (!saved) return;
    reset(defaults(member));
    onClose();
  }

  return (
    <AnimatePresence>
      {open ? (
        <>
          {/* Backdrop overlay */}
          <motion.div
            className="fixed inset-0 z-[39] bg-brand-dark/40 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={requestClose}
          />
          <motion.section
            ref={dialogRef}
            className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[760px] flex-col overflow-x-hidden border-l border-border-default bg-brand-white shadow-[0_0_60px_rgba(26,26,46,0.18)]"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 260, damping: 30 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby={dialogTitleId}
            tabIndex={-1}
          >
            <div className="member-form-header relative flex items-center justify-between border-b border-border-default px-4 py-4 lg:px-6 lg:py-5">
              <div className="absolute inset-x-0 bottom-0 h-[2px] bg-gradient-to-r from-brand-primary via-[#F0447D] to-transparent" />
              <div className="flex items-center gap-3 lg:gap-4">
                <div className="grid h-12 w-12 place-items-center overflow-hidden rounded-full bg-brand-white p-1 shadow-sm ring-1 ring-black/10 lg:h-14 lg:w-14">
                  <img className="h-full w-full object-contain rounded-full" src="/brand/fitness-world-logo-tight.png" alt="Fitness World logo" />
                </div>
                <div>
                  <p className="font-mono text-[12px] font-semibold text-brand-primary lg:text-[13px]">{member?.regNo ?? "FW-AUTO"}</p>
                  <h2 id={dialogTitleId} className="text-[20px] font-bold text-text-primary lg:text-[22px]">{member ? "Edit Member" : "Add Member"}</h2>
                </div>
              </div>
              <Button aria-label="Close member form" title="Close" variant="ghost" className="!text-text-secondary hover:!bg-surface-overlay hover:!text-text-primary" onClick={requestClose} disabled={isSubmitting}>
                <X size={20} />
              </Button>
            </div>

            <form className="scrollbar-soft flex-1 overflow-y-auto pb-28" onSubmit={handleSubmit(submit)}>
              <div className="flex flex-wrap items-center gap-3 border-b border-border-default bg-surface-raised px-4 py-3 sm:flex-col sm:justify-center sm:gap-0 sm:py-6">
                <div className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-border-default bg-brand-white shadow-sm ring-2 ring-brand-primary-light sm:h-24 sm:w-24 sm:rounded-full sm:ring-4">
                  {watch("avatar") ? (
                    <img src={watch("avatar")} alt="Profile preview" className="h-full w-full object-cover" />
                  ) : (
                    <span className="text-[20px] font-black text-text-muted">{watch("name") ? watch("name").slice(0, 2).toUpperCase() : "FW"}</span>
                  )}
                </div>

                {/* Hidden File Inputs */}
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
                  capture="environment"
                  className="hidden"
                  onChange={handleImageFile}
                />

                <div className="flex min-w-0 flex-wrap gap-1.5 sm:mt-3 sm:gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex min-h-10 items-center gap-1.5 rounded-lg border border-border-default bg-brand-white px-2.5 py-1.5 text-[11px] font-bold text-text-primary shadow-sm transition-colors hover:bg-surface-raised sm:px-3 sm:text-[12px]"
                  >
                    <Upload size={13} className="text-text-secondary" />
                    Upload Photo
                  </button>
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="flex min-h-10 items-center gap-1.5 rounded-lg border border-border-default bg-brand-white px-2.5 py-1.5 text-[11px] font-bold text-text-primary shadow-sm transition-colors hover:bg-surface-raised sm:px-3 sm:text-[12px]"
                  >
                    <Camera size={13} className="text-brand-primary" />
                    Take Live Photo
                  </button>
                </div>

                {watch("avatar") && (
                  <button
                    type="button"
                    className="text-[12px] font-bold text-status-expired hover:underline sm:mt-2"
                    onClick={(e) => {
                      e.stopPropagation();
                      setValue("avatar", "", { shouldDirty: true });
                    }}
                  >
                    Remove Photo
                  </button>
                )}
              </div>

              <Section title="Training Type" delay={0.05}>
                <div className="grid gap-3 md:grid-cols-1 lg:gap-4">
                  <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                    Training Type
                    <select className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3" {...register("trainingType")}>
                      {trainingTypeOptions.map((option) => (
                        <option key={option}>{option}</option>
                      ))}
                    </select>
                  </label>
                </div>
              </Section>

              <Section title={isNewCouple ? "Member 1 Details" : "Bio Data"} delay={0.1}>
                <div className="grid gap-3 md:grid-cols-2 lg:gap-4">
                  <Input label="Name" error={errors.name?.message} {...register("name")} />
                  <Input
                    label="Phone"
                    inputMode="numeric"
                    error={errors.phone?.message}
                    {...register("phone", {
                      onChange: (event) => {
                        const target = event.target as HTMLInputElement;
                        target.value = normalizePhone(target.value);
                      },
                    })}
                  />
                  <Input id="member-email" label="Email (optional)" type="email" error={errors.email?.message} {...register("email")} />
                  <Input label="Age" type="number" error={errors.age?.message} {...register("age", { valueAsNumber: true })} />
                  <label className="grid gap-2 text-[15px] font-semibold">
                    Gender
                    <select className="studio-input w-full px-4 py-2.5 lg:py-3" {...register("gender")}>
                      {genderOptions.map((option) => (
                        <option key={option}>{option}</option>
                      ))}
                    </select>
                  </label>
                  <Input label={member ? "Original Join Date" : "Join Date"} type="date" error={errors.joinDate?.message} readOnly={Boolean(member)} {...register("joinDate")} />
                  <Input label="Reg No" value={member?.regNo ?? "Auto generated"} readOnly />
                </div>
                <div className="mt-3 lg:mt-4">
                  <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                    Address
                    <textarea
                      className="studio-input min-h-20 w-full px-3 py-2.5 text-[14px] font-normal lg:min-h-24 lg:px-4 lg:py-3 lg:text-[15px]"
                      placeholder="Enter member's address..."
                      {...register("address")}
                    />
                    {errors.address?.message && <p className="text-[12px] font-medium text-status-expired">{errors.address.message}</p>}
                  </label>
                </div>
                <div className="grid gap-2 rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-3 lg:p-4">
                  <div>
                    <p className="text-[13px] font-bold text-text-primary">Message permissions</p>
                    <p className="mt-0.5 text-[12px] font-medium text-text-secondary">Record consent for each channel. Changing the phone or email resets its receipt consent.</p>
                  </div>
                  <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                    <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("smsReminderOptIn")} />
                    SMS reminders agreed
                  </label>
                  <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                    <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("whatsappReminderOptIn")} />
                    WhatsApp reminders agreed
                  </label>
                  <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                    <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("whatsappReceiptOptIn")} />
                    WhatsApp payment receipts agreed
                  </label>
                </div>
              </Section>

              <Section title={isNewCouple ? "Member 1 Body Metrics" : "Body Metrics"} delay={0.15}>
                <div className="grid gap-3 md:grid-cols-[1fr_1fr_128px] lg:gap-4">
                  <Input label="Weight kg" type="number" step="0.01" error={errors.weightKg?.message} {...register("weightKg", { valueAsNumber: true })} />
                  <Input label="Height cm" type="number" step="0.01" error={errors.heightCm?.message} {...register("heightCm", { valueAsNumber: true })} />
                  <div className="rounded-[var(--radius-card)] bg-brand-primary-light p-3 lg:p-4">
                    <p className="text-[12px] font-bold uppercase tracking-wider text-brand-primary">BMI</p>
                    <p className="mt-1.5 text-[26px] font-black text-text-primary lg:mt-2 lg:text-[28px]">{bmi || "0.00"}</p>
                  </div>
                </div>
              </Section>

              <Section title={isNewCouple ? "Member 1 Goal" : "Goal"} delay={0.2}>
                <div className="grid gap-2 md:grid-cols-2 lg:gap-3">
                  {goalOptions.map((option) => (
                    <label key={option} className="flex min-h-11 items-center gap-3 rounded-[var(--radius-card)] border border-border-default bg-brand-white px-3 text-[14px] font-semibold text-text-primary transition-colors hover:border-brand-primary/40 lg:min-h-12 lg:px-4 lg:text-[15px]">
                      <input className="h-4 w-4 accent-brand-primary" type="radio" value={option} {...register("goal")} />
                      {option}
                    </label>
                  ))}
                </div>
                {goal === "Other" ? <Input label="Other Goal" error={errors.goalOther?.message} {...register("goalOther")} /> : null}
              </Section>

              <Section title={isNewCouple ? "Member 1 Health Notes" : "Health Notes"} delay={0.25}>
                <div className="grid gap-3 lg:gap-4">
                  {(
                    [
                      ["healthProblem", "Health Problem"],
                      ["specialInstruction", "Special Instruction"],
                      ["warmupExercises", "Warmup Exercises"],
                      ["flexibilityTraining", "Flexibility Training"],
                      ["cardioTraining", "Cardio Training"],
                    ] as const
                  ).map(([name, label]) => (
                    <label key={name} className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                      {label}
                      <textarea className="studio-input min-h-20 w-full px-3 py-2.5 text-[14px] font-normal lg:min-h-24 lg:px-4 lg:py-3 lg:text-[15px]" {...register(name)} />
                    </label>
                  ))}
                </div>
              </Section>

              {isNewCouple ? (
                <Section title="Member 2 Details" delay={0.28}>
                  <div className="rounded-[var(--radius-card)] border border-brand-primary/15 bg-brand-primary-light/35 px-3 py-2.5 text-[12px] font-bold leading-5 text-brand-primary lg:px-4">
                    Couple entry creates two member records and splits the shared fee totals for clean reports.
                  </div>
                  <div className="grid gap-3 md:grid-cols-2 lg:gap-4">
                    <Input id="partner-name" label="Name" error={errors.partnerName?.message} {...register("partnerName")} />
                    <Input
                      id="partner-phone"
                      label="Phone"
                      inputMode="numeric"
                      error={errors.partnerPhone?.message}
                      {...register("partnerPhone", {
                        onChange: (event) => {
                          const target = event.target as HTMLInputElement;
                          target.value = normalizePhone(target.value);
                        },
                      })}
                    />
                    <Input id="partner-email" label="Email (optional)" type="email" error={errors.partnerEmail?.message} {...register("partnerEmail")} />
                    <Input id="partner-age" label="Age" type="number" error={errors.partnerAge?.message} {...register("partnerAge", { valueAsNumber: true })} />
                    <label className="grid gap-2 text-[15px] font-semibold">
                      Gender
                      <select className="studio-input w-full px-4 py-2.5 lg:py-3" {...register("partnerGender")}>
                        {genderOptions.map((option) => (
                          <option key={option}>{option}</option>
                        ))}
                      </select>
                    </label>
                    <Input id="partner-join-date" label="Join Date" type="date" error={errors.partnerJoinDate?.message} {...register("partnerJoinDate")} />
                    <div className="rounded-[var(--radius-card)] bg-brand-primary-light p-3 lg:p-4">
                      <p className="text-[12px] font-bold uppercase tracking-wider text-brand-primary">BMI</p>
                      <p className="mt-1.5 text-[26px] font-black text-text-primary lg:mt-2 lg:text-[28px]">{partnerBmi || "0.00"}</p>
                    </div>
                    <Input id="partner-weight-kg" label="Weight kg" type="number" step="0.01" error={errors.partnerWeightKg?.message} {...register("partnerWeightKg", { valueAsNumber: true })} />
                    <Input id="partner-height-cm" label="Height cm" type="number" step="0.01" error={errors.partnerHeightCm?.message} {...register("partnerHeightCm", { valueAsNumber: true })} />
                  </div>
                  <div className="mt-3 lg:mt-4">
                    <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                      Address
                      <textarea
                        className="studio-input min-h-20 w-full px-3 py-2.5 text-[14px] font-normal lg:min-h-24 lg:px-4 lg:py-3 lg:text-[15px]"
                        placeholder="Enter partner member's address..."
                        {...register("partnerAddress")}
                      />
                      {errors.partnerAddress?.message && <p className="text-[12px] font-medium text-status-expired">{errors.partnerAddress.message}</p>}
                    </label>
                  </div>
                  <div className="grid gap-2 rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-3 lg:p-4">
                    <div>
                      <p className="text-[13px] font-bold text-text-primary">Member 2 message permissions</p>
                      <p className="mt-0.5 text-[12px] font-medium text-text-secondary">Record this member’s preferences separately.</p>
                    </div>
                    <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                      <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("partnerSmsReminderOptIn")} />
                      SMS reminders agreed
                    </label>
                    <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                      <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("partnerWhatsappReminderOptIn")} />
                      WhatsApp reminders agreed
                    </label>
                    <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                      <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("partnerWhatsappReceiptOptIn")} />
                      WhatsApp payment receipts agreed
                    </label>
                    <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                      <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("partnerSmsReceiptOptIn")} />
                      SMS payment receipts agreed
                    </label>
                    <label className="flex min-h-11 items-center gap-3 rounded-lg bg-brand-white px-3 text-[13px] font-semibold text-text-primary">
                      <input className="h-4 w-4 accent-brand-primary" type="checkbox" {...register("partnerEmailReceiptOptIn")} />
                      Email payment receipts agreed
                    </label>
                  </div>
                  <div className="grid gap-2 md:grid-cols-2 lg:gap-3">
                    {goalOptions.map((option) => (
                      <label key={option} className="flex min-h-11 items-center gap-3 rounded-[var(--radius-card)] border border-border-default bg-brand-white px-3 text-[14px] font-semibold text-text-primary transition-colors hover:border-brand-primary/40 lg:min-h-12 lg:px-4 lg:text-[15px]">
                        <input className="h-4 w-4 accent-brand-primary" type="radio" value={option} {...register("partnerGoal")} />
                        {option}
                      </label>
                    ))}
                  </div>
                  {partnerGoal === "Other" ? <Input id="partner-other-goal" label="Other Goal" error={errors.partnerGoalOther?.message} {...register("partnerGoalOther")} /> : null}
                  <div className="grid gap-3 lg:gap-4">
                    {(
                      [
                        ["partnerHealthProblem", "Health Problem"],
                        ["partnerSpecialInstruction", "Special Instruction"],
                        ["partnerWarmupExercises", "Warmup Exercises"],
                        ["partnerFlexibilityTraining", "Flexibility Training"],
                        ["partnerCardioTraining", "Cardio Training"],
                      ] as const
                    ).map(([name, label]) => (
                      <label key={name} className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                        {label}
                        <textarea className="studio-input min-h-20 w-full px-3 py-2.5 text-[14px] font-normal lg:min-h-24 lg:px-4 lg:py-3 lg:text-[15px]" {...register(name)} />
                      </label>
                    ))}
                  </div>
                </Section>
              ) : null}

              <Section title="Membership" delay={0.3}>
                {member ? (
                  <div className="grid gap-3 rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-4">
                    <p className="text-[13px] font-semibold leading-5 text-text-secondary">
                      Use Renew to change this plan and Payment Desk to record collections. That keeps the member’s payment history accurate.
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {[
                        ["Plan", member.planType],
                        ["Membership dates", `${formatDisplayDate(member.membershipStart)} – ${formatDisplayDate(member.membershipDue)}`],
                        ["Plan fee", `₹${member.feesAmount}`],
                        ["Payment status", member.paymentStatus],
                        ["Collected", `₹${member.partialPaidAmount}`],
                        ["Balance", `₹${getMemberPendingAmount(member)}`],
                      ].map(([label, value]) => (
                        <div key={label} className="rounded-[var(--radius-card)] bg-brand-white px-3 py-2.5">
                          <p className="text-[10px] font-black uppercase tracking-wider text-text-muted">{label}</p>
                          <p className="mt-1 text-[14px] font-bold text-text-primary">{value}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <>
                    {isNewCouple ? (
                      <p className="rounded-[var(--radius-card)] border border-sky-100 bg-sky-50/70 px-3 py-2.5 text-[12px] font-bold leading-5 text-sky-800">
                        Enter the couple's total fee here. GymOS splits it between both member records.
                      </p>
                    ) : null}
                    <div className="grid gap-3 md:grid-cols-2 lg:gap-4">
                      <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                        Plan Type
                        <select className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3" {...register("planType")}>
                          {planOptions.map((option) => <option key={option}>{option}</option>)}
                        </select>
                      </label>
                      <Input label="Start Date" type="date" error={errors.membershipStart?.message} {...register("membershipStart")} />
                      <Input
                        label={isCustomPlan ? "Plan End Date" : "Plan End Date (Auto)"}
                        type="date"
                        error={errors.membershipDue?.message}
                        {...register("membershipDue")}
                        readOnly={!isCustomPlan}
                      />
                      <Input label="Fees" type="number" step="1" error={errors.feesAmount?.message} {...register("feesAmount", { valueAsNumber: true })} />
                      <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                        Payment Status
                        <select className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3" {...register("paymentStatus")}>
                          {paymentOptions.map((option) => <option key={option}>{option}</option>)}
                        </select>
                      </label>
                      {!member && paymentStatus !== "Pending" ? (
                        <label className="grid gap-2 text-[14px] font-semibold lg:text-[15px]">
                          Payment Method
                          <select className="studio-input w-full px-3 py-2.5 lg:px-4 lg:py-3" {...register("initialPaymentMethod")}>
                            {paymentMethodOptions.map((option) => <option key={option}>{option}</option>)}
                          </select>
                          <span className="text-[12px] font-medium text-text-muted">After you confirm the cash or transfer outside GymOS, we’ll record today’s receipt. GymOS does not verify UPI or bank payments.</span>
                        </label>
                      ) : null}
                      {paymentStatus === "Partially Paid" ? (
                        <>
                          <Input
                            label="Partial Paid Amount"
                            type="number"
                            step="1"
                            error={errors.partialPaidAmount?.message}
                            {...register("partialPaidAmount", { valueAsNumber: true })}
                          />
                          <div className="rounded-[var(--radius-card)] border border-amber-200 bg-amber-50/50 p-3 lg:p-4">
                            <p className="text-[12px] font-bold uppercase tracking-wider text-amber-700">Remaining Balance</p>
                            <p className="mt-1.5 text-[24px] font-black text-amber-900 lg:mt-2 lg:text-[26px]">₹{watch("balanceAmount") || 0}</p>
                          </div>
                        </>
                      ) : null}
                    </div>
                    <div className="grid gap-2 rounded-[var(--radius-card)] border border-border-default bg-surface-raised p-3 lg:grid-cols-[1fr_auto] lg:items-center lg:p-4">
                      <div>
                        <p className="text-[11px] font-black uppercase tracking-wider text-brand-primary">Due date rule</p>
                        <p className="mt-1 text-[13px] font-bold leading-5 text-text-primary lg:text-[14px]">{planDueSummary}</p>
                        <p className="mt-1 text-[12px] font-semibold leading-5 text-text-secondary">
                          {isCustomPlan
                            ? "Custom plan: set the exact end date needed for this member."
                            : "Fixed plan: choose only the start date. GymOS locks the plan end date."}
                        </p>
                      </div>
                      <div className="grid min-w-44 gap-1 rounded-[var(--radius-card)] bg-brand-white px-3 py-2 shadow-sm">
                        <span className="text-[10px] font-black uppercase tracking-wider text-text-muted">{getPlanDurationLabel(planType)}</span>
                        <strong className="text-[15px] text-text-primary">{formatDisplayDate(membershipDue)}</strong>
                        <span className="text-[10px] font-black uppercase tracking-wider text-brand-primary">{isCustomPlan ? "editable" : "auto locked"}</span>
                      </div>
                    </div>
                  </>
                )}
              </Section>

              <div className="fixed bottom-0 right-0 w-full max-w-[760px] border-t border-border-default bg-brand-white/95 px-4 py-3 shadow-[0_-20px_50px_rgba(26,26,46,0.08)] backdrop-blur-xl lg:px-6 lg:py-4">
                {showCloseWarning ? (
                  <div className="mb-2 flex items-center gap-3 rounded-[var(--radius-card)] bg-amber-50 px-3 py-2.5 text-status-due lg:mb-3 lg:px-4 lg:py-3">
                    <AlertTriangle size={18} />
                    <span className="text-[14px] font-semibold lg:text-[15px]">Unsaved changes</span>
                    <Button className="ml-auto" variant="secondary" onClick={() => setShowCloseWarning(false)}>
                      Keep Editing
                    </Button>
                    <Button variant="danger" onClick={onClose}>
                      Discard
                    </Button>
                  </div>
                ) : null}
                <Button className="w-full" type="submit" disabled={isSubmitting}>
                  {isSubmitting ? <Loader2 size={19} className="animate-spin" /> : <Save size={20} />}
                  {isSubmitting ? "Saving member…" : isNewCouple ? "Save Couple Members" : member ? "Save Changes" : "Add Member"}
                </Button>
              </div>
            </form>
          </motion.section>
        </>
      ) : null}
    </AnimatePresence>
  );
}
