import type { JsonWebKey } from "node:crypto";

/**
 * Everything about ABDM that is an address, a name or a choice, in one place. SPEC.md says which published document each value comes from, and lists
 * under "Not confirmed" the ones no public document settles. Those can be changed here, or in the environment, without touching the flows.
 */
export type Sandbox = boolean;
export interface Endpoints { /** Health information exchange. */ gateway: string; /** ABHA service. */ abha: string; /** X-CM-ID. */ cmId: string; /** What the counter's QR code opens. */ shareQr: string }
const NHA: Record<"sandbox" | "production", Endpoints> = {
  sandbox: { gateway: "https://dev.abdm.gov.in", abha: "https://abhasbx.abdm.gov.in/abha/api", cmId: "sbx", shareQr: "https://phrsbx.abdm.gov.in/share-profile" },
  // Not confirmed: the two production addresses that no public document gives (abha, shareQr). Settle them with the production keys.
  production: { gateway: "https://apis.abdm.gov.in", abha: "https://abha.abdm.gov.in/api/abha", cmId: "abdm", shareQr: "https://phr.abdm.gov.in/share-profile" },
};

const HIECM = "/api/hiecm";
/** Calls to the gateway. */
export const PATH = {
  session: `${HIECM}/gateway/v3/sessions`, services: `${HIECM}/gateway/v3/bridge-services`, bridgeUrl: `${HIECM}/gateway/v3/bridge/url`,
  linkToken: `${HIECM}/v3/token/generate-token`, link: `${HIECM}/hip/v3/link/carecontext`, contextChanged: `${HIECM}/hip/v3/link/context/notify`,
  onDiscover: `${HIECM}/user-initiated-linking/v3/patient/care-context/on-discover`, onLinkInit: `${HIECM}/user-initiated-linking/v3/link/care-context/on-init`, onLinkConfirm: `${HIECM}/user-initiated-linking/v3/link/care-context/on-confirm`,
  onShare: `${HIECM}/patient-share/v3/on-share`,
  hipOnConsent: `${HIECM}/consent/v3/request/hip/on-notify`, hipOnRequest: `${HIECM}/data-flow/v3/health-information/hip/on-request`, transferDone: `${HIECM}/data-flow/v3/health-information/notify`,
  consentInit: `${HIECM}/consent/v3/request/init`, consentStatus: `${HIECM}/consent/v3/request/status`, hiuOnConsent: `${HIECM}/consent/v3/request/hiu/on-notify`, consentFetch: `${HIECM}/consent/v3/fetch`, dataRequest: `${HIECM}/data-flow/v3/health-information/request`,
} as const;
/** Calls to the ABHA service. */
export const ABHA_PATH = {
  certificate: "/v3/profile/public/certificate",
  enrolOtp: "/v3/enrollment/request/otp", enrolByAadhaar: "/v3/enrollment/enrol/byAadhaar", enrolMobile: "/v3/enrollment/auth/byAbdm", suggestions: "/v3/enrollment/enrol/suggestion", enrolAddress: "/v3/enrollment/enrol/abha-address",
  loginOtp: "/v3/profile/login/request/otp", loginVerify: "/v3/profile/login/verify", loginUser: "/v3/profile/login/verify/user", account: "/v3/profile/account", card: "/v3/profile/account/abha-card",
  addressOtp: "/v3/phr/web/login/abha/request/otp", addressVerify: "/v3/phr/web/login/abha/verify", addressProfile: "/v3/phr/web/login/profile/abha-profile", addressCard: "/v3/phr/web/login/profile/abha/phr-card",
} as const;
/** What the gateway calls here. It adds these to the callback address registered for the hospital's client id. */
export const CALLBACK_ROOT = "/abdm";

/** The bounds ABDM sets on time. */
export const TIMING = { transferMinutes: 20, linkTokenDays: 180, shareAnswerSeconds: 30, linkCodeMinutes: 10, freshMs: 5 * 60_000 } as const;
/** ABDM wants a code expiry in the on-share answer. Not confirmed: that the unit is seconds. */
export const SHARE_TOKEN_EXPIRY = "1800";
/** Not confirmed: whether pages are counted from 0 or 1. The reference implementation sends 0 of 1 for a single page and receivers here accept both. */
export const FIRST_PAGE = 0;

export const HI_TYPES = ["OPConsultation", "Prescription", "DiagnosticReport", "DischargeSummary", "ImmunizationRecord", "HealthDocumentRecord", "WellnessRecord"] as const;
export type HiType = (typeof HI_TYPES)[number];
/** The purposes a consent may be asked for. */
export const PURPOSES = { CAREMGT: "Care Management", BTG: "Break the Glass", PUBHLTH: "Public Health", HPAYMT: "Healthcare Payment", DSRCH: "Disease Specific Healthcare Research", PATRQT: "Self Requested" } as const;
export const PURPOSE_URI = "http://terminology.hl7.org/ValueSet/v3-PurposeOfUse";
/** Who is asking, named by their medical council registration. */
export const REGISTRATION_SYSTEM = "https://www.mciindia.org";

/** Who may sign what the gateway sends. The V3 documentation publishes none of this and says to ask when a system is taken on, so it comes from the environment. */
export interface GatewayTrust {
  /** The exact `iss` of tokens the gateway sends. */
  readonly issuer: string;
  /** Every registered hospital and app holds tokens from the same issuer, so a token must also name the gateway itself: this claim, with this value. */
  readonly caller: { claim: string; value: string };
  /** The gateway's published signing keys (JWKS), cached: this runs before a caller has proved anything. */
  signingKeys(): Promise<JsonWebKey[]>;
}
export interface AbdmPlatform {
  /** STAND-IN is the local imitation the tests use. Nothing it confirms is ever shown as verified. */
  readonly kind: "NHA" | "STAND-IN";
  endpoints(sandbox: Sandbox): Endpoints;
  /** Null: nobody can prove to be the gateway, so nothing it would send is accepted. */
  trust(sandbox: Sandbox): GatewayTrust | null;
  /** Where the gateway can reach this API from the internet, without a slash at the end. Null: it cannot. */
  readonly publicUrl: string | null;
  /** REQUIRED: a consent counts only when its signature checks out. RECORD_ONLY: it counts because the gateway itself delivered it; the record says the signature was not checked. */
  readonly consentSignature: "REQUIRED" | "RECORD_ONLY";
  readonly fetch: typeof fetch;
  /** Records may be sent to addresses inside a private network. Only ever true in tests. */
  readonly allowPrivateHosts: boolean;
}

/** What an ABHA is called once the other side has confirmed it. */
export const confirmedStatus = (p: AbdmPlatform, sandbox: Sandbox): "VERIFIED" | "SANDBOX" | "TEST" => (p.kind === "STAND-IN" ? "TEST" : sandbox ? "SANDBOX" : "VERIFIED");

/** The keys behind an address, kept for ten minutes. A failed look-up keeps the last good ones and is not repeated for half a minute. */
export function jwksFrom(url: string, get: typeof fetch): () => Promise<JsonWebKey[]> {
  let keys: JsonWebKey[] = [], until = 0, busy: Promise<void> | null = null;
  const load = async () => {
    try {
      const r = await get(url, { signal: AbortSignal.timeout(8000), redirect: "error" });
      const body = r.ok ? ((await r.json()) as { keys?: JsonWebKey[] }) : null;
      if (!Array.isArray(body?.keys)) throw new Error("no keys");
      keys = body.keys; until = Date.now() + 600_000;
    } catch { until = Date.now() + 30_000; }
  };
  return async () => { if (Date.now() >= until) await (busy ??= load().finally(() => { busy = null; })); return keys; };
}

const https = (name: string, v: string | undefined): string | null => {
  if (!v?.trim()) return null;
  const u = URL.canParse(v.trim()) ? new URL(v.trim()) : null;
  if (!u || u.protocol !== "https:" || u.username || u.search || u.hash) throw new Error(`${name} must be an https address`);
  return u.href.replace(/\/+$/, "");
};

/** The connection to the National Health Authority. It is always there and does nothing until a hospital enters credentials of its own. */
export function createAbdm(env: Record<string, string | undefined> = process.env): AbdmPlatform {
  const trust = (e: "SANDBOX" | "PRODUCTION"): GatewayTrust | null => {
    const issuer = env[`ABDM_${e}_TOKEN_ISSUER`]?.trim(), caller = /^([^=\s]+)=(\S+)$/.exec(env[`ABDM_${e}_TOKEN_CALLER`]?.trim() ?? ""), keys = https(`ABDM_${e}_JWKS_URL`, env[`ABDM_${e}_JWKS_URL`]);
    return issuer && caller && keys ? { issuer, caller: { claim: caller[1]!, value: caller[2]! }, signingKeys: jwksFrom(keys, fetch) } : null;
  };
  const trusted = { true: trust("SANDBOX"), false: trust("PRODUCTION") };
  const signature = env["ABDM_CONSENT_SIGNATURE"]?.trim() || "required";
  if (signature !== "required" && signature !== "record-only") throw new Error("ABDM_CONSENT_SIGNATURE must be required or record-only");
  return {
    kind: "NHA", endpoints: (s) => NHA[s ? "sandbox" : "production"], trust: (s) => trusted[`${s}`], publicUrl: https("ABDM_PUBLIC_URL", env["ABDM_PUBLIC_URL"]),
    consentSignature: signature === "required" ? "REQUIRED" : "RECORD_ONLY", fetch: (...a) => fetch(...a), allowPrivateHosts: false,
  };
}
