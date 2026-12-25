export const ORDER_STATUS = {
  ORDERED: 'bg-sky-100 text-sky-700',
  COLLECTED: 'bg-amber-100 text-amber-700',
  RESULTED: 'bg-brand-100 text-brand-700',
  RELEASED: 'bg-brand-800 text-white',
  CANCELLED: 'bg-stone-200 text-stone-600',
} as const

export const STATUS_WORD = { ORDERED: 'To collect', COLLECTED: 'Collected', RESULTED: 'To verify', RELEASED: 'Released', CANCELLED: 'Cancelled' } as const

/** Where an order stands, for the person who asked for it. */
export const STAND = { ORDERED: 'Sample to be taken', COLLECTED: 'In the laboratory', RESULTED: 'Results being checked', RELEASED: 'Report ready', CANCELLED: 'Cancelled' } as const
