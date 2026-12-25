/** How long a time is held for a booking that has not been paid for yet. The payment page lasts as long. */
export const HOLD_MINUTES = 20;
export const staleBefore = (now = new Date()) => new Date(now.getTime() - HOLD_MINUTES * 60_000);
/** For a `where` on visits that take up a doctor's time: all but the closed ones and the unpaid bookings whose hold has run out. */
export const stillHeld = (now = new Date()) => ({ status: { notIn: ["CANCELLED" as const, "NO_SHOW" as const] }, NOT: { status: "PENDING_PAYMENT" as const, createdAt: { lt: staleBefore(now) } } });
