import { networkError, ProviderError, type MessageProvider, type OutgoingMessage } from "./provider";
import { fill, LANGUAGES, TEMPLATES, type TemplateName } from "./templates";

/**
 * SMS through Gupshup's Enterprise gateway. Written from its public documentation and tried only against a stand-in: check it with your own account
 * before going live.
 *   sending           https://docs.gupshup.io/docs/send-message-to-single-number
 *   POST and answers  https://prod-enterprise.gupshup.io/help/in/EnterpriseAPIDocument.pdf
 *   error codes       https://docs.gupshup.io/docs/error-codes
 *   delivery reports  https://docs.gupshup.io/docs/real-time-delivery-reports
 *
 * In India every commercial SMS must match a template approved on an operator's DLT portal, sent under a registered header (SMS_SENDER_ID) for a
 * registered business (SMS_DLT_ENTITY_ID). So a message goes out only when its template has an approved number for its language; anything else is
 * refused here with the reason, instead of being dropped by the operator without a word.
 */
export type DltTemplates = Partial<Record<string, Partial<Record<string, { id: string; /** The approved words, when they differ from ours, with our {names} for the blanks. */ text?: string }>>>>;

export function readDltTemplates(json: string): DltTemplates {
  let all: DltTemplates;
  try { all = JSON.parse(json) as DltTemplates; } catch { throw new Error("SMS_DLT_TEMPLATES is not valid JSON"); }
  const problems: string[] = [];
  for (const [name, langs] of Object.entries(all)) {
    const ours = TEMPLATES[name as Exclude<TemplateName, "MANUAL">];
    if (!ours) { problems.push(`${name} is not one of our templates`); continue; }
    for (const [lang, t] of Object.entries(langs ?? {})) {
      if (!LANGUAGES.some((l) => l.code === lang)) { problems.push(`${name}: ${lang} is not a language we send`); continue; }
      if (t!.id && !/^\d{10,25}$/.test(t!.id)) problems.push(`${name} (${lang}): the template number must be digits only`);
      const known = new Set([...ours[lang as "en"].matchAll(/\{(\w+)\}/g)].map((m) => m[1]!));
      for (const m of (t!.text ?? "").matchAll(/\{([^}]*)\}/g)) if (!known.has(m[1]!)) problems.push(`${name} (${lang}): {${m[1]}} is not one of this template's blanks (${[...known].join(", ")})`);
    }
  }
  if (problems.length) throw new Error(`SMS_DLT_TEMPLATES:\n - ${problems.join("\n - ")}`);
  return all;
}

// From the error-code list. Everything not named here is about the one message.
const ACCOUNT = new Set(["102", "103", "104", "108", "110", "123", "124", "127", "143", "170", "172", "175", "194", "203", "230", "231", "238", "239", "240"]);
const TEMPORARY = new Set(["100", "117", "125", "145", "190"]);

/** What one blank may hold: one line, and no longer than the 40 characters the operators check for. */
const tidy = (v: string | number) => String(v).replace(/\s+/g, " ").trim().slice(0, 40);

export class GupshupProvider implements MessageProvider {
  readonly name = "gupshup";
  readonly idempotent = false; // its documentation offers no way to repeat a request safely
  readonly freeText = false;
  constructor(private o: { userId: string; password: string; sender: string; entityId: string; templates: DltTemplates; url?: string; timeoutMs?: number }) {}

  async send(m: OutgoingMessage) {
    if (m.channel !== "SMS") throw new ProviderError("this gateway sends SMS only", false);
    const lang = m.language === "hi" ? "hi" : "en";
    const approved = this.o.templates[m.template]?.[lang];
    if (!approved?.id) throw new ProviderError(m.template === "MANUAL" ? "SMS rules allow only approved texts, so a message written by hand cannot be sent by SMS" : `no approved SMS template for ${m.template} (${lang})`, false);
    const text = approved.text ?? TEMPLATES[m.template as Exclude<TemplateName, "MANUAL">][lang];
    // A link is never shortened here: a cut link would open nothing.
    const body = fill(text, Object.fromEntries(Object.entries(m.vars ?? {}).map(([k, v]) => [k, k === "link" ? v : tidy(v)])));
    const own = m.reference.replace(/-/g, "");
    const form = new URLSearchParams({
      method: "sendMessage", v: "1.1", auth_scheme: "Plain", format: "TEXT", userid: this.o.userId, password: this.o.password,
      send_to: m.to.replace(/\D/g, ""), msg: body, msg_type: /[^\x20-\x7e]/.test(body) ? "Unicode_text" : "Text",
      mask: this.o.sender, principalEntityId: this.o.entityId, dltTemplateId: approved.id, msg_id: own, extra: own,
    });
    let answer: string, status: number;
    try {
      // The account's password is in the form, so it travels in the body and never in an address that a proxy could write down.
      const res = await fetch(this.o.url ?? "https://enterprise.smsgupshup.com/GatewayAPI/rest", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString(), redirect: "error", signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000) });
      status = res.status; answer = (await res.text()).trim();
    } catch (e) { throw networkError(e); }
    if (status === 429 || status >= 500) throw new ProviderError(`gateway answered ${status}`, true);
    const [outcome, second = "", third = ""] = answer.split("|").map((x) => x.trim());
    if (outcome?.toLowerCase() === "success" && third) return { providerRef: third };
    if (outcome?.toLowerCase() === "error") {
      const kind = ACCOUNT.has(second) ? "account" : TEMPORARY.has(second) ? "temporary" : "message";
      throw new ProviderError(`gateway refused it (${second}): ${third.slice(0, 150)}`, kind === "temporary", kind);
    }
    throw new ProviderError(`gateway answered ${status} in a form we do not know`, false, "uncertain");
  }
}

export interface DeliveryReport { refs: string[]; outcome: "DELIVERED" | "FAILED"; reason?: string; at?: Date; /** WhatsApp cannot reach this number, so it goes out again as a text message. */ useSms?: boolean }
const WORDS: Record<string, string> = {
  ABSENT_SUBSCRIBER: "the phone was off or out of reach", CALL_BARRED: "the phone does not accept messages like this", UNKNOWN_SUBSCRIBER: "the number does not exist", SERVICE_DOWN: "the operator's service was down",
  SYSTEM_FAILURE: "the operator had a fault", DND_FAIL: "the number is on Do Not Disturb", BLOCKED: "blocked by the operator", INBOXFULL: "the phone's inbox is full", MSG_DOES_NOT_MATCH_TEMPLATE: "the text does not match the approved template",
};
/** One report from the address's query (GET), or up to twenty in a JSON list (POST). Anything that is not a final answer is left out. */
export function gupshupReports(query: Record<string, unknown>, body: unknown): DeliveryReport[] {
  const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
  const one = (e: Record<string, unknown>): DeliveryReport | null => {
    const refs = [e["externalId"], e["msg_id"], e["extra"]].map(str).filter((x) => x.length > 5 && x.length < 200);
    const said = (str(e["status"]) || str(e["eventType"])).toUpperCase(), cause = str(e["cause"]).toUpperCase();
    const outcome = ["SUCCESS", "DELIVERED"].includes(said) ? "DELIVERED" : ["FAILURE", "FAILED"].includes(said) ? "FAILED" : null;
    if (refs.length === 0 || !outcome) return null;
    const ts = Number(str(e["deliveredTS"]) || str(e["eventTs"]));
    return { refs, outcome, ...(outcome === "FAILED" ? { reason: `Not delivered: ${WORDS[cause] ?? (cause ? cause.toLowerCase().replace(/[^a-z0-9]+/g, " ").slice(0, 80) : "no reason given")}` } : {}), ...(ts > 1.5e12 && ts < Date.now() + 86_400_000 ? { at: new Date(ts) } : {}) };
  };
  const events = Array.isArray(body) ? body.slice(0, 100) : [query];
  return events.flatMap((e) => { const r = e && typeof e === "object" ? one(e as Record<string, unknown>) : null; return r ? [r] : []; });
}
