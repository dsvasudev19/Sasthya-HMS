/**
 * The gateways' own checkout screens. They are native code: a development or store build has them, Expo Go does not, and there the app shows the
 * server's payment page inside itself (PayPage). Which gateway is used is the server's choice (PAYMENT_PROVIDER); the order says which.
 */
import { NativeModules, TurboModuleRegistry } from 'react-native'

export interface Checkout { provider: 'razorpay' | 'cashfree' | 'test'; /** The same checkout as a page of the server, for where the native screens are not. */ pageUrl: string; orderId: string; amountPaise: number; environment: 'sandbox' | 'production'; description: string; keyId?: string; paymentSessionId?: string; name?: string; phone?: string }

const has = (name: string) => !!(TurboModuleRegistry.get(name) ?? (NativeModules as Record<string, unknown>)[name])
/** Each gateway has its own native half; a build has the one it was made with. */
export const nativeCheckout = (provider: Checkout['provider']): boolean => (provider === 'razorpay' ? has('RNRazorpayCheckout') : provider === 'cashfree' && has('CashfreePgApi'))

/** Shows the checkout and comes back when it closes. True when it reported success; only the server can say that money moved. */
export async function openCheckout(c: Checkout): Promise<boolean> {
  // Required here, not at the top: each library reaches for its native half as soon as it is loaded.
  if (c.provider === 'razorpay') {
    const razorpay = (require('react-native-razorpay') as { default: { open: (options: object) => Promise<unknown> } }).default
    return razorpay.open({ key: c.keyId, order_id: c.orderId, amount: c.amountPaise, currency: 'INR', name: 'Swasthya', description: c.description, prefill: { contact: c.phone, name: c.name }, theme: { color: '#12684a' } }).then(() => true, () => false)
  }
  const { CFPaymentGatewayService: cashfree } = require('react-native-cashfree-pg-sdk') as typeof import('react-native-cashfree-pg-sdk')
  const { CFDropCheckoutPayment, CFEnvironment, CFSession, CFThemeBuilder } = require('cashfree-pg-api-contract') as typeof import('cashfree-pg-api-contract')
  const session = new CFSession(c.paymentSessionId!, c.orderId, c.environment === 'production' ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX)
  const theme = new CFThemeBuilder().setNavigationBarBackgroundColor('#12684a').setNavigationBarTextColor('#ffffff').setButtonBackgroundColor('#12684a').setButtonTextColor('#ffffff').build()
  return new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => { cashfree.removeCallback(); resolve(ok) }
    cashfree.setCallback({ onVerify: () => done(true), onError: () => done(false) })
    cashfree.doPayment(new CFDropCheckoutPayment(session, null, theme))
  })
}
