import { z } from "zod";
import { HI_TYPES } from "./config";

/**
 * What the gateway sends here, as published for V3 (SPEC.md, "Callbacks"). Only what is used is checked, and fields nobody here knows are let through:
 * the gateway may add some. Text is bounded, so nothing endless reaches the database.
 */
const text = (max: number) => z.string().max(max);
const id = text(200).min(1);
const when = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "is not a time").transform((s) => new Date(s));
/** Numbers and strings are both seen for codes and numbers. */
const loose = z.union([z.string(), z.number()]).transform(String);
export const replyTo = z.object({ requestId: z.string().uuid() });
export const error = z.object({ code: loose.nullish(), message: text(2000).nullish() }).nullish().transform((e) => (e && (e.code || e.message) ? { code: e.code ? e.code.replace(/[:\s]+$/, "") : null, message: e.message || `Error ${e.code}` } : null));
/** Some answers carry `resp` where others say `response`. */
const answers = z.object({ response: replyTo.optional(), resp: replyTo.optional(), error }).refine((b) => b.response ?? b.resp, "names no request");
export const requestOf = (b: { response?: { requestId: string } | undefined; resp?: { requestId: string } | undefined }) => (b.response ?? b.resp)!.requestId;

export const onToken = answers.and(z.object({ abhaAddress: text(100).nullish(), linkToken: text(8000).nullish() }));
export const onLink = answers.and(z.object({ status: text(300).nullish() }));
export const onChanged = answers.and(z.object({ acknowledgement: z.object({ status: text(50) }).nullish() }));

const identifiers = z.array(z.object({ type: text(40), value: loose.pipe(text(100)) })).max(20).nullish().transform((v) => v ?? []);
export const discover = z.object({ transactionId: z.string().uuid(), patient: z.object({ id, verifiedIdentifiers: identifiers, unverifiedIdentifiers: identifiers, name: text(200).min(1), gender: text(10), yearOfBirth: z.coerce.number().int().min(1850).max(2200) }) });
const chosen = z.object({ referenceNumber: id, careContexts: z.array(z.object({ referenceNumber: id })).max(500) });
export const linkInit = z.object({ transactionId: z.string().uuid(), abhaAddress: id, patient: z.union([z.array(chosen).max(50), chosen.transform((c) => [c])]) });
export const linkConfirm = z.object({ confirmation: z.object({ token: loose.pipe(text(20)), linkRefNumber: z.string().uuid() }) });

const permission = z.object({ accessMode: text(20).nullish(), dateRange: z.object({ from: when, to: when }), dataEraseAt: when.nullish(), frequency: z.unknown().optional() });
/** The parts of a consent artefact this system acts on. The whole of it is kept as it came. */
export const consentDetail = z.object({
  consentId: id, patient: z.object({ id }), careContexts: z.array(z.object({ patientReference: id, careContextReference: id })).max(2000).nullish().transform((v) => v ?? []),
  purpose: z.object({ text: text(300).nullish(), code: text(40) }), hip: z.object({ id, name: text(300).nullish() }).nullish(), hiu: z.object({ id, name: text(300).nullish() }).nullish(), requester: z.object({ name: text(300).nullish() }).nullish(),
  hiTypes: z.array(text(60)).max(30), permission, dataEraseAt: when.nullish(),
}).transform((d, ctx) => { const eraseAt = d.permission.dataEraseAt ?? d.dataEraseAt; if (!eraseAt) { ctx.addIssue("names no date to erase the data on"); return z.NEVER; } return { ...d, eraseAt, from: d.permission.dateRange.from, to: d.permission.dateRange.to }; });
export type ConsentDetail = z.output<typeof consentDetail>;
export const CONSENT_STATUS = ["GRANTED", "EXPIRED", "DENIED", "REQUESTED", "REVOKED"] as const;
export const hipConsent = z.object({ notification: z.object({ status: z.enum(CONSENT_STATUS), consentId: id, consentDetail: z.unknown().optional(), signature: z.unknown().optional(), grantAcknowledgement: z.unknown().optional() }) });

const keyMaterial = z.object({ cryptoAlg: text(40), curve: text(40), dhPublicKey: z.object({ expiry: when.nullish(), parameters: text(200).nullish(), keyValue: text(2000) }), nonce: text(100) });
export const hiRequest = z.object({ transactionId: id, hiRequest: z.object({ consent: z.object({ id }), dateRange: z.object({ from: when, to: when }), dataPushUrl: text(2000), keyMaterial }) });

export const share = z.object({
  intent: text(60).nullish(), metaData: z.object({ hipId: id, context: text(60).nullish(), counterId: text(60).nullish() }),
  profile: z.object({ patient: z.object({
    abhaNumber: loose.nullish(), abhaAddress: text(100).min(3), name: text(200).min(1), gender: text(10).nullish(), dayOfBirth: loose.nullish(), monthOfBirth: loose.nullish(), yearOfBirth: loose.nullish(), phoneNumber: loose.nullish(),
    address: z.object({ line: text(500).nullish(), district: text(100).nullish(), state: text(100).nullish(), pincode: loose.nullish() }).nullish(),
  }) }),
});

export const onConsentInit = answers.and(z.object({ consentRequest: z.object({ id }).nullish() }));
const artefacts = z.array(z.object({ id })).max(500).nullish().transform((v) => v ?? []);
export const onConsentStatus = answers.and(z.object({ consentRequest: z.object({ id, status: text(40), consentArtefacts: artefacts }).nullish() }));
export const hiuConsent = z.object({ notification: z.object({ consentRequestId: text(200).nullish(), status: z.enum(CONSENT_STATUS), reason: text(1000).nullish(), consentArtefacts: artefacts }) });
export const onConsentFetch = answers.and(z.object({ consent: z.object({ status: text(40), consentDetail: z.unknown(), signature: z.unknown().optional() }).nullish() }));
export const onDataRequest = answers.and(z.object({ hiRequest: z.object({ transactionId: id, sessionStatus: text(40).nullish() }).nullish() }));

export const pushed = z.object({
  pageNumber: z.coerce.number().int().min(0).max(10_000), pageCount: z.coerce.number().int().min(1).max(10_000), transactionId: id,
  entries: z.array(z.object({ content: z.string().max(40_000_000).nullish(), link: z.unknown().optional(), media: text(100).nullish(), checksum: text(200).nullish(), careContextReference: id })).max(500), keyMaterial,
});
export const isHiType = (s: string): boolean => (HI_TYPES as readonly string[]).includes(s);
