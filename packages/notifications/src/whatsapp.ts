import { networkError, ProviderError, type MessageProvider, type OutgoingMessage } from "./provider";
import type { DeliveryReport } from "./gupshup";
import { fill, type AccountTemplate, type Language, type TemplateName } from "./templates";

/**
 * WhatsApp through Meta's own Cloud API. Written from its public documentation and tried only against a stand-in: check it with your own account
 * before going live.
 *   sending           https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages/
 *   documents         https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media
 *   error codes       https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
 *   delivery reports  https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status
 *   the webhook       https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint
 *   writing templates https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review/
 *
 * A hospital starts the conversation, so only templates that Meta has approved may be sent. All of them are listed here, once: this is what to create in
 * WhatsApp Manager, word for word, under the same name, with a PDF as the header where `document` is set (`pnpm --filter @hms/notifications templates`
 * prints the list). Sign-in codes and links stay on SMS and email: Meta asks for a different kind of template for those.
 */
export type WhatsappTemplate = Exclude<TemplateName, "MANUAL" | AccountTemplate> | "OWNER_SUMMARY";
export interface WhatsappSpec { name: string; category: "UTILITY" | "MARKETING"; /** The blanks in order: {{1}} is the first. The order is the same in every language. */ params: string[]; document?: boolean; text: Record<Language, string> }
/** What we would file it under. Meta decides, and may charge or limit a message by it. */
export const WHATSAPP_TEMPLATES: Record<WhatsappTemplate, WhatsappSpec> = {
  APPOINTMENT_CONFIRMED: { name: "hms_appointment_confirmed", category: "UTILITY", params: ["name", "hospital", "date", "time", "token"], text: {
    en: "Hello {name}, your appointment at {hospital} is booked for {date}, {time}. Your token number is {token}.",
    hi: "नमस्ते {name}, {hospital} में आपका अपॉइंटमेंट {date}, {time} को बुक हो गया है। आपका टोकन नंबर {token} है।" } },
  APPOINTMENT_REMINDER: { name: "hms_appointment_reminder", category: "UTILITY", params: ["name", "hospital", "date", "time", "token"], text: {
    en: "Hello {name}, a reminder of your appointment at {hospital} on {date} at {time}. Your token number is {token}. Please arrive on time.",
    hi: "नमस्ते {name}, याद दिलाना: {hospital} में आपका अपॉइंटमेंट {date} को {time} बजे है। आपका टोकन नंबर {token} है। कृपया समय पर पहुँचें।" } },
  FOLLOWUP_REMINDER: { name: "hms_followup_reminder", category: "UTILITY", params: ["name", "hospital", "date"], text: {
    en: "Hello {name}, your doctor at {hospital} has asked you to come for a follow-up visit on {date}. Please call us if you cannot come.",
    hi: "नमस्ते {name}, {hospital} के डॉक्टर ने आपको {date} को दोबारा दिखाने के लिए कहा है। यदि आप नहीं आ सकते, तो कृपया हमें फ़ोन करें।" } },
  CARD_EXPIRY: { name: "hms_card_expiry", category: "MARKETING", params: ["name", "cardNo", "hospital", "date"], text: {
    en: "Hello {name}, the plan of your health card {cardNo} at {hospital} ends on {date}. You can renew it at the counter.",
    hi: "नमस्ते {name}, आपके हेल्थ कार्ड {cardNo} का {hospital} में प्लान {date} को समाप्त हो रहा है। आप काउंटर पर नवीनीकरण कर सकते हैं।" } },
  REPORT_READY: { name: "hms_report_ready", category: "UTILITY", params: ["name", "orderNo", "hospital"], text: {
    en: "Hello {name}, your lab report {orderNo} at {hospital} is ready. See it in the Swasthya app or collect it at the counter.",
    hi: "नमस्ते {name}, आपकी लैब रिपोर्ट {orderNo} {hospital} में तैयार है। स्वास्थ्य ऐप में देखें या काउंटर से लें।" } },
  TELE_READY: { name: "hms_video_ready", category: "UTILITY", params: ["name", "doctor", "hospital"], text: {
    en: "Hello {name}, Dr {doctor} of {hospital} is ready for your video consultation. Open the Swasthya app, go to Visits and tap Join the video visit.",
    hi: "नमस्ते {name}, डॉ. {doctor}, {hospital}, आपके वीडियो परामर्श के लिए तैयार हैं। स्वास्थ्य ऐप खोलें, मुलाक़ातें में जाकर वीडियो मुलाक़ात में शामिल हों दबाएँ।" } },
  PAYMENT_LINK: { name: "hms_payment_link", category: "UTILITY", params: ["name", "billNo", "amount", "hospital", "link"], text: {
    en: "Hello {name}, your bill {billNo} of Rs {amount} at {hospital} can be paid online here: {link} Please ask the counter if anything is not clear.",
    hi: "नमस्ते {name}, {hospital} का आपका बिल {billNo}, Rs {amount}, यहाँ ऑनलाइन जमा करें: {link} कुछ स्पष्ट न हो तो काउंटर पर पूछें।" } },
  FEEDBACK: { name: "hms_feedback", category: "MARKETING", params: ["name", "hospital", "link"], text: {
    en: "Hello {name}, thank you for coming to {hospital}. Tell us how it went, it takes 10 seconds: {link} Thank you.",
    hi: "नमस्ते {name}, {hospital} आने के लिए धन्यवाद। आपका अनुभव कैसा रहा, 10 सेकंड में बताएँ: {link} धन्यवाद।" } },
  BILL_COPY: { name: "hms_bill_copy", category: "UTILITY", params: ["name", "billNo", "hospital"], document: true, text: {
    en: "Hello {name}, your bill {billNo} from {hospital} is attached. This PDF is for you only.",
    hi: "नमस्ते {name}, {hospital} का आपका बिल {billNo} साथ में है। यह PDF केवल आपके लिए है।" } },
  PAYMENT_RECEIVED: { name: "hms_payment_received", category: "UTILITY", params: ["name", "billNo", "hospital"], document: true, text: {
    en: "Hello {name}, we have received your payment on bill {billNo}. The receipt from {hospital} is attached. Thank you.",
    hi: "नमस्ते {name}, बिल {billNo} पर आपका भुगतान मिल गया है। {hospital} की रसीद साथ में है। धन्यवाद।" } },
  RX_COPY: { name: "hms_prescription_copy", category: "UTILITY", params: ["name", "hospital"], document: true, text: {
    en: "Hello {name}, your prescription from {hospital} is attached. This PDF is for you only.",
    hi: "नमस्ते {name}, {hospital} का आपका पर्चा साथ में है। यह PDF केवल आपके लिए है।" } },
  REPORT_COPY: { name: "hms_report_copy", category: "UTILITY", params: ["name", "orderNo", "hospital"], document: true, text: {
    en: "Hello {name}, your report {orderNo} from {hospital} is attached. This PDF is for you only.",
    hi: "नमस्ते {name}, {hospital} की आपकी रिपोर्ट {orderNo} साथ में है। यह PDF केवल आपके लिए है।" } },
  OWNER_SUMMARY: { name: "hms_owner_summary", category: "UTILITY", params: ["hospital", "date", "collected", "billed", "visits", "beds", "dues", "cash"], text: {
    en: "Summary of {hospital} for {date}. Collected {collected}. Billed {billed}. Visits {visits}. Beds {beds}. Still to collect {dues}. Cash {cash}. Open Overview in Swasthya for the rest.",
    hi: "{hospital}" } },
};
WHATSAPP_TEMPLATES.OWNER_SUMMARY.text.hi = WHATSAPP_TEMPLATES.OWNER_SUMMARY.text.en; // staff messages are in English
export const isWhatsappTemplate = (t: string): t is WhatsappTemplate => Object.hasOwn(WHATSAPP_TEMPLATES, t);
/** The words to type into WhatsApp Manager: the same text, with the blanks numbered. */
export const whatsappText = (t: WhatsappTemplate, lang: Language) => WHATSAPP_TEMPLATES[t].params.reduce((s, p, i) => s.replaceAll(`{${p}}`, `{{${i + 1}}}`), WHATSAPP_TEMPLATES[t].text[lang]);
/** What the patient reads, for our own log. */
export const whatsappBody = (t: WhatsappTemplate, lang: string, vars: Record<string, unknown>) => fill(WHATSAPP_TEMPLATES[t].text[lang === "hi" ? "hi" : "en"], vars);

// From the error-code list. Everything not named here is about the one message.
const ACCOUNT = new Set([0, 3, 10, 33, 190, 368, 131005, 131031, 131037, 131042, 131045, 133010]);
const TEMPORARY = new Set([4, 80007, 130429, 131016, 131048, 131056, 131057, 133004]);
/** Not a WhatsApp number (or its owner never accepted the terms), and a template that is not approved, paused or switched off: an SMS can still arrive. */
const BY_SMS = new Set([131026, 132001, 132015, 132016]);
const WORDS: Record<number, string> = {
  131026: "this number is not on WhatsApp", 131049: "WhatsApp held it back, because this person gets many such messages", 131050: "the patient has stopped such messages on WhatsApp", 132000: "the approved template has a different number of blanks",
  132001: "Meta has not approved this template in this language", 132012: "the approved template does not match", 132015: "Meta has paused this template", 132016: "Meta has switched this template off", 131053: "the PDF could not be sent", 131042: "the WhatsApp account has a payment problem", 190: "the WhatsApp access token has expired",
};
interface MetaError { code?: number; title?: string; message?: string }
export function whatsappError(status: number, e: MetaError | undefined): ProviderError {
  const code = Number(e?.code ?? NaN), account = ACCOUNT.has(code) || (code >= 200 && code <= 299) || (Number.isNaN(code) && (status === 401 || status === 403));
  const temporary = !account && (TEMPORARY.has(code) || status === 429 || (Number.isNaN(code) && status >= 500));
  // "Unknown error" after our request arrived: it may have gone out.
  const kind = account ? "account" : temporary ? "temporary" : code === 131000 || (status >= 500 && !WORDS[code]) ? "uncertain" : "message";
  return Object.assign(new ProviderError(`WhatsApp refused it (${Number.isNaN(code) ? status : code}): ${WORDS[code] ?? String(e?.title ?? e?.message ?? "no reason given").slice(0, 150)}`, kind === "temporary", kind), { useSms: account || BY_SMS.has(code) });
}

/** One blank: a single line. Meta refuses line breaks, tabs and runs of spaces in a blank. */
const tidy = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 500) || "-";

export class WhatsappProvider implements MessageProvider {
  readonly name = "whatsapp";
  readonly idempotent = false; // the documentation offers no way to repeat a request safely
  readonly freeText = false;
  readonly whatsapp = true;
  constructor(private o: { phoneNumberId: string; token: string; version?: string; url?: string; timeoutMs?: number }) {}
  private at(what: string) { return `${(this.o.url ?? "https://graph.facebook.com").replace(/\/$/, "")}/${this.o.version ?? "v24.0"}/${this.o.phoneNumberId}/${what}`; }

  private async post(what: string, body: string | FormData, sends: boolean): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetch(this.at(what), { method: "POST", headers: { authorization: `Bearer ${this.o.token}`, ...(typeof body === "string" ? { "content-type": "application/json" } : {}) }, body, redirect: "error", signal: AbortSignal.timeout(this.o.timeoutMs ?? 15_000) });
    } catch (e) { const err = networkError(e); throw sends || err.kind === "temporary" ? err : new ProviderError(err.message, true); } // an upload that got no answer reached nobody
    const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || answer["error"]) { const err = whatsappError(res.status, answer["error"] as MetaError | undefined); throw !sends && err.kind === "uncertain" ? new ProviderError(err.message, true) : err; }
    return answer;
  }

  async send(m: OutgoingMessage) {
    if (m.channel !== "WHATSAPP") throw new ProviderError("this connection sends WhatsApp messages only", false);
    if (!isWhatsappTemplate(m.template)) throw Object.assign(new ProviderError("WhatsApp allows only approved texts, so this cannot be sent there", false), { useSms: true });
    const t = WHATSAPP_TEMPLATES[m.template], components: object[] = [];
    if (t.document) {
      if (!m.document) throw Object.assign(new ProviderError("the paper to send is no longer there", false), { useSms: true });
      let doc: object;
      if ("link" in m.document) doc = { link: m.document.link, filename: m.document.filename };
      else {
        const form = new FormData();
        form.set("messaging_product", "whatsapp"); form.set("type", "application/pdf"); form.set("file", new Blob([new Uint8Array(m.document.bytes)], { type: "application/pdf" }), m.document.filename);
        const id = (await this.post("media", form, false))["id"];
        if (typeof id !== "string") throw new ProviderError("WhatsApp took the PDF but gave no number for it", true);
        doc = { id, filename: m.document.filename };
      }
      components.push({ type: "header", parameters: [{ type: "document", document: doc }] });
    }
    components.push({ type: "body", parameters: t.params.map((p) => ({ type: "text", text: tidy(m.vars?.[p]) })) });
    const answer = await this.post("messages", JSON.stringify({
      messaging_product: "whatsapp", recipient_type: "individual", to: m.to.replace(/\D/g, ""), type: "template", biz_opaque_callback_data: m.reference,
      template: { name: t.name, language: { code: m.language === "hi" ? "hi" : "en" }, components },
    }), true);
    const id = (answer["messages"] as { id?: string }[] | undefined)?.[0]?.id;
    if (!id) throw new ProviderError("WhatsApp answered in a form we do not know", false, "uncertain");
    return { providerRef: id };
  }
}

/** What a webhook call from Meta says: how messages ended, and who asked to stop. Everything else in it is left out. */
export function whatsappEvents(body: unknown, phoneNumberId?: string): { reports: DeliveryReport[]; stops: string[] } {
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object").slice(0, 1000) : []);
  const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
  const reports: DeliveryReport[] = [], stops: string[] = [];
  for (const entry of list(obj(body)["entry"])) for (const change of list(entry["changes"])) {
    if (change["field"] !== "messages") continue;
    const value = obj(change["value"]), about = obj(value["metadata"])["phone_number_id"];
    if (phoneNumberId && about !== undefined && String(about) !== phoneNumberId) continue; // another number of the same account
    for (const s of list(value["statuses"])) {
      const outcome = ["delivered", "read"].includes(String(s["status"])) ? "DELIVERED" as const : s["status"] === "failed" ? "FAILED" as const : null;
      const refs = [s["id"], typeof s["biz_opaque_callback_data"] === "string" ? s["biz_opaque_callback_data"].replace(/-/g, "") : ""].filter((x): x is string => typeof x === "string" && x.length > 5 && x.length < 300);
      if (!outcome || !refs.length) continue;
      const err = outcome === "FAILED" ? whatsappError(400, list(s["errors"])[0] as MetaError | undefined) : null, ts = Number(s["timestamp"]) * 1000;
      reports.push({ refs, outcome, ...(err ? { reason: err.message, useSms: err.useSms } : {}), ...(ts > 1.5e12 && ts < Date.now() + 86_400_000 ? { at: new Date(ts) } : {}) });
    }
    for (const m of list(value["messages"])) {
      const said = String(m["type"] === "button" ? obj(m["button"])["text"] : obj(m["text"])["body"] ?? "").trim().toLowerCase();
      if (/^(stop|unsubscribe|बंद|रोकें|बंद करें)[.!।]?$/.test(said) && /^91\d{10}$/.test(String(m["from"]))) stops.push(String(m["from"]).slice(-10));
    }
  }
  return { reports, stops };
}
