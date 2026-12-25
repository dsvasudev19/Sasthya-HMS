/** A browser has no native checkout; the app opens the gateway's payment page there. */
import type { Checkout } from './checkout'

export type { Checkout }
export const nativeCheckout = (_provider: Checkout['provider']): boolean => false
export const openCheckout = (_c: Checkout): Promise<boolean> => Promise.reject(new Error('No native checkout in a browser'))
