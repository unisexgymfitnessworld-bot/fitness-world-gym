# GymOS UI/UX Design Brief

## Design intent

Make a trainer's day feel calm and controlled: identify who needs attention, finish a task in a few clear steps, and leave a trustworthy record. Existing brand colors are vivid pink (`#B51248`) and ink (`#1A1A2E`); keep the brand while using light neutral surfaces for dense operational data. The working dashboard should feel like an efficient desk, not a developer console.

The strongest patterns to borrow from products such as Revolut, Wise, Airbnb, and Duolingo are the reasons behind their patterns: a clear hierarchy for the next action, readable financial states, consistent spacing, short feedback loops, and progressive disclosure. Do not copy their branding or interaction wholesale. Product principle references: [Revolut design principles](https://www.revolut.com/blog/post/our-top-5-design-principles-at-revolut/) and [Duolingo's core tabs redesign](https://blog.duolingo.com/core-tabs-redesign/).

## Information architecture

1. **Today / Dashboard:** actionable count, due/expiry follow-ups, collections for a labeled period, recent activity, attendance, and quick add.
2. **Members:** searchable list with status, next due, plan, balance; filters remain visible and reversible.
3. **Member profile:** identity and plan summary → payment desk/receipt history → attendance/progress → renewal history.
4. **Settings:** trainer profile, gym closure schedule, notification/provider settings, password/security.
5. **Developer console:** separate protected operational area, never mixed with daily trainer tasks.

## Key flows

### New member

- Start with name and phone; reveal optional profile/training information in a secondary section.
- Plan section presents duration choices and computed end date immediately. Label date rules in plain language.
- Payment section asks “What did they pay today?” and then shows amount due. Do not ask a trainer to derive a balance.
- Couple enrollment explains how price/payment are split before save.
- After save, confirm the member, plan end, collected amount, balance, and next action.

### Payment and renewal

- Keep **Collect payment** and **Renew plan** as distinct actions. A receipt must not imply renewal.
- Payment form shows current total due and a clear amount input, method, paid date, optional note, then resulting balance preview.
- Renewal confirmation summarizes old plan → chosen plan, dates, new fee, payment received, carried balance, and total remaining.
- The trainer explicitly confirms. Payment settling does not automatically trigger renewal.

### Attendance and closure

- A fast attendance action starts with member search/selection and today's local date.
- Sundays and a named closure show a friendly blocked state explaining why and when the gym reopens.
- Schedule UI lets trainer add/remove named dates; clearly say that closures stop attendance logging and do not move plan end dates.

## Visual system

- **Color:** primary pink for primary action and brand cues; ink for headings; white/light slate surfaces; green for complete, amber for due/attention, red for error/expired, blue for information. Pair every status color with text/icon.
- **Typography:** Inter, already configured. Use a compact heading scale (12–14 eyebrow, 18–24 section, 28–36 page) and highly legible tabular numerals for currency/date summaries.
- **Spacing:** 4px base grid; 8/12/16/24/32/40 spacing. Dense tables get row alignment and enough touch height; forms use larger vertical rhythm.
- **Surfaces:** 12px cards and 16px panels from current tokens; restrained borders and shadows. Reserve saturated gradient for primary moments, not every card.
- **Icons:** Lucide family with consistent 1.8–2px stroke; selected states may use filled icon plus label and shape.
- **Motion:** 120–220ms action feedback, 250–350ms panel transition, no continuous ornamental animation in work surfaces. Respect `prefers-reduced-motion`.
- **Haptics:** light feedback for ordinary action; success/error vibration only when available and only after the server result is known. Never rely on haptics alone.

## Interaction requirements

- All remote actions show immediate pressed/loading feedback and disable duplicate submission.
- Prefer optimistic list/metric updates only when rollback and stale-response handling are safe; server remains canonical.
- Use skeletons for initial data load, not for a settled empty result. Error/empty/loading states differ.
- Empty member list: small branded illustration/icon, “Your trainer desk is ready,” one **Add member** action.
- Empty follow-up list: “You're all caught up” plus next check time.
- Search empty: echo current search with a clear-filter action.
- Forms use inline validation near the field, preserve entered values on failure, and focus the first invalid field.
- Confirm destructive delete, display undo only when backend semantics support it, and retain audit history.
- Toasts are brief, accessible live-region messages; critical payment success also appears near the receipt/balance.

## Responsive behavior

- **Mobile (320–767px):** single column, sticky primary action, compact KPI cards, member rows/cards with one dominant action; drawer becomes a full-height sheet. Avoid horizontal scroll for core fields.
- **Tablet (768–1199px):** dashboard two-column where useful, table remains readable or becomes cards, settings and profile use split panels.
- **Desktop (1200px+):** stable left-to-right scan path, wider table and profile side panels, keyboard-friendly dense operations.
- Test at 320, 375, 768, 1024, and 1440 CSS pixels; support browser zoom and safe-area insets.

## Accessibility and content

- Keyboard and screen-reader access for every action, visible focus, label each form field, announce async completion, maintain logical focus on modal open/close.
- Minimum 44px targets; verify text and component contrast. Never communicate payment state only with color.
- Human copy: “₹1,500 is still due” and “This gym is closed on Sunday” instead of status codes/system errors.
- Explain whether a failure happened before or after data was saved; keep notifications separate from payment success.

## Quality review checklist

- Can trainer answer: who needs attention, what is due, and what to do next within five seconds?
- Does each payment/renewal panel show the amount actually collected and remaining balance?
- Are date, timezone, plan duration, and closure rules visible where they affect action?
- Does every screen include loading, empty, error, success, and offline states where relevant?
- Does the workflow work with keyboard, touch, reduced motion, and data provider down?

## Current design pass

The trainer dashboard and member profile use a light, neutral work surface with a single pink primary action and semantic status badges. The trainer navigation and member search now match that surface; the separate developer console can keep its dark treatment because it is a protected technical tool. This is a focused consistency pass, not a complete screen-by-screen visual acceptance review. Review onboarding, member edit/renewal, payments, attendance, reports, settings, and mobile layouts against the checklist before calling the redesign finished.
