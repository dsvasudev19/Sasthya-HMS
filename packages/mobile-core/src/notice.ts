/** What a notification may point at: a place in the app, never an address or a command. The server names it in `screen`. */
export const place = (data: unknown): string => { const w = (data as { screen?: unknown } | null)?.screen; return typeof w === 'string' && /^[a-z-]{2,30}$/.test(w) ? w : 'notifications' }

/** The two kinds the server sends with (packages/notifications/src/push.ts). Android shows nothing at all for a kind the phone has not been told about, so both apps set up both. */
export const CHANNELS = { urgent: 'urgent', other: 'default' } as const
