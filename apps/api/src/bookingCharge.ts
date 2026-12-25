/**
 * Part of a consultation fee, taken when the visit is booked from the app. It is a part-payment of the visit's own bill, not a charge on top: at
 * check-in that bill is already there, and the desk collects what is left.
 */
/** BOOKING_CHARGE_PERCENT of the fee, in whole rupees. 10 when unset; 0 takes nothing at booking. */
export function bookingCharge(totalPaise: number, env: Record<string, string | undefined> = process.env): number {
  const set = Number(env["BOOKING_CHARGE_PERCENT"]?.trim() || 10), percent = Number.isFinite(set) ? Math.min(100, Math.max(0, set)) : 10;
  return Math.min(totalPaise, Math.round((totalPaise * percent) / 10_000) * 100);
}
