export type Language = "en" | "hi";
export const LANGUAGES: { code: Language; label: string }[] = [{ code: "en", label: "English" }, { code: "hi", label: "हिन्दी" }];

export type TemplateName = "APPOINTMENT_CONFIRMED" | "APPOINTMENT_REMINDER" | "FOLLOWUP_REMINDER" | "CARD_EXPIRY" | "REPORT_READY" | "TELE_READY" | "PAYMENT_LINK" | "FEEDBACK" | PaperTemplate | "OWNER_SUMMARY" | "MANUAL" | AccountTemplate;
/** A bill, a prescription or a report for the patient's phone: a link by SMS, the PDF itself on WhatsApp. The words say nothing of what is in it. */
export type PaperTemplate = "BILL_COPY" | "PAYMENT_RECEIVED" | "RX_COPY" | "REPORT_COPY";
export const PAPER_TEMPLATES: string[] = ["BILL_COPY", "PAYMENT_RECEIVED", "RX_COPY", "REPORT_COPY"] satisfies PaperTemplate[];

/** About a person's own sign-in. Sent at once and never put in a hospital's message log, because most of them carry a code or a link. */
export type AccountTemplate = "OTP" | "INVITE" | "RESET_CODE" | "RESET_LINK" | "CONTACT_CODE" | "PASSWORD_CHANGED" | "CONTACT_CHANGED" | "ABHA_LINK_CODE";
/** These hold something that opens an account: they are never written to a log. */
export const SECRET_TEMPLATES: string[] = ["OTP", "INVITE", "RESET_CODE", "RESET_LINK", "CONTACT_CODE", "ABHA_LINK_CODE"] satisfies AccountTemplate[];

/** What each blank holds, as the DLT portals ask for it. TRAI's direction of 18 November 2025 wants every variable in a content template tagged with
 *  its kind: https://trai.gov.in/sites/default/files/2025-11/Directions_18112025_0.PDF (annexure I). */
const TAG: Record<string, "numeric" | "url" | "alphanumeric"> = { code: "numeric", token: "numeric", link: "url" };

export const TEMPLATES: Record<Exclude<TemplateName, "MANUAL">, Record<Language, string>> = {
  APPOINTMENT_CONFIRMED: {
    en: "{hospital}: Hi {name}, your appointment is booked for {date}, {time}. Token #{token}.",
    hi: "{hospital}: नमस्ते {name}, आपका अपॉइंटमेंट {date}, {time} को बुक हो गया है। टोकन #{token}।",
  },
  APPOINTMENT_REMINDER: {
    en: "{hospital}: Reminder, {name}, your appointment is on {date} at {time}. Token #{token}. Please arrive on time.",
    hi: "{hospital}: याद दिलाना, {name}, आपका अपॉइंटमेंट {date} को {time} बजे है। टोकन #{token}। कृपया समय पर पहुँचें।",
  },
  FOLLOWUP_REMINDER: {
    en: "{hospital}: Hi {name}, the doctor has asked you to come for a follow-up visit on {date}.",
    hi: "{hospital}: नमस्ते {name}, डॉक्टर ने आपको {date} को दोबारा दिखाने के लिए कहा है।",
  },
  CARD_EXPIRY: {
    en: "{hospital}: Hi {name}, your health card {cardNo} plan ends on {date}. Renew at the counter to keep free consultations.",
    hi: "{hospital}: नमस्ते {name}, आपके हेल्थ कार्ड {cardNo} का प्लान {date} को समाप्त हो रहा है। मुफ़्त परामर्श जारी रखने के लिए काउंटर पर नवीनीकरण करें।",
  },
  REPORT_READY: {
    en: "{hospital}: Hi {name}, your lab report {orderNo} is ready. View it in the Swasthya app or collect it at the counter.",
    hi: "{hospital}: नमस्ते {name}, आपकी लैब रिपोर्ट {orderNo} तैयार है। स्वास्थ्य ऐप में देखें या काउंटर से लें।",
  },
  TELE_READY: {
    en: "{hospital}: Hi {name}, Dr {doctor} is ready for your video consultation. Open the Swasthya app, go to Visits and tap Join the video visit.",
    hi: "{hospital}: नमस्ते {name}, डॉ. {doctor} आपके वीडियो परामर्श के लिए तैयार हैं। स्वास्थ्य ऐप खोलें, मुलाक़ातें में जाकर वीडियो मुलाक़ात में शामिल हों दबाएँ।",
  },
  PAYMENT_LINK: {
    en: "{hospital}: Hi {name}, your bill {billNo} of Rs {amount} can be paid online at {link}",
    hi: "{hospital}: नमस्ते {name}, आपके बिल {billNo} के Rs {amount} यहाँ ऑनलाइन जमा करें: {link}",
  },
  FEEDBACK: {
    en: "{hospital}: Hi {name}, thank you for coming to us. Tell us how it went, it takes 10 seconds: {link}",
    hi: "{hospital}: नमस्ते {name}, हमारे यहाँ आने के लिए धन्यवाद। आपका अनुभव कैसा रहा, 10 सेकंड में बताएँ: {link}",
  },
  BILL_COPY: {
    en: "{hospital}: Hi {name}, your bill {billNo} is here: {link} The link works for 7 days.",
    hi: "{hospital}: नमस्ते {name}, आपका बिल {billNo} यहाँ है: {link} यह लिंक 7 दिन तक काम करेगा।",
  },
  PAYMENT_RECEIVED: {
    en: "{hospital}: Hi {name}, we have received your payment on bill {billNo}. Receipt: {link} The link works for 7 days.",
    hi: "{hospital}: नमस्ते {name}, बिल {billNo} पर आपका भुगतान मिल गया है। रसीद: {link} यह लिंक 7 दिन तक काम करेगा।",
  },
  RX_COPY: {
    en: "{hospital}: Hi {name}, your prescription is here: {link} The link works for 7 days.",
    hi: "{hospital}: नमस्ते {name}, आपका पर्चा यहाँ है: {link} यह लिंक 7 दिन तक काम करेगा।",
  },
  REPORT_COPY: {
    en: "{hospital}: Hi {name}, your report {orderNo} is here: {link} The link works for 7 days.",
    hi: "{hospital}: नमस्ते {name}, आपकी रिपोर्ट {orderNo} यहाँ है: {link} यह लिंक 7 दिन तक काम करेगा।",
  },
  OWNER_SUMMARY: {
    en: "{hospital}, {date}: collected {collected}, billed {billed}, visits {visits}, beds {beds}, still to collect {dues}, cash {cash}. Swasthya",
    hi: "{hospital}, {date}: मिला {collected}, बिल {billed}, विज़िट {visits}, बेड {beds}, बाकी {dues}, नकद {cash}. Swasthya",
  },
  OTP: {
    en: "Your Swasthya code is {code}. It is valid for 5 minutes. Do not share it with anyone.",
    hi: "आपका स्वास्थ्य कोड {code} है। यह 5 मिनट तक मान्य है। इसे किसी से साझा न करें।",
  },
  INVITE: {
    en: "{hospital} has invited you to join its staff on Swasthya. Open {link} to accept. If you did not expect this, ignore it.",
    hi: "{hospital} ने आपको स्वास्थ्य पर अपने स्टाफ़ में शामिल होने का निमंत्रण भेजा है। स्वीकार करने के लिए {link} खोलें। यदि आपको इसकी उम्मीद नहीं थी, तो इसे अनदेखा करें।",
  },
  RESET_CODE: {
    en: "{code} is your code to choose a new Swasthya password. It is valid for 10 minutes. If you did not ask for it, ignore this message. Do not share it with anyone.",
    hi: "{code} आपका नया स्वास्थ्य पासवर्ड चुनने का कोड है। यह 10 मिनट तक मान्य है। यदि आपने इसे नहीं माँगा, तो इस संदेश को अनदेखा करें। इसे किसी से साझा न करें।",
  },
  RESET_LINK: {
    en: "{hospital}: open {link} to choose a new Swasthya password. The link works once, for one hour. If you did not ask for it, tell your hospital admin.",
    hi: "{hospital}: नया स्वास्थ्य पासवर्ड चुनने के लिए {link} खोलें। यह लिंक एक बार, एक घंटे तक काम करता है। यदि आपने इसे नहीं माँगा, तो अपने अस्पताल के एडमिन को बताएँ।",
  },
  CONTACT_CODE: {
    en: "{code} is your Swasthya code to confirm this contact. It is valid for 10 minutes. Do not share it with anyone.",
    hi: "{code} इस संपर्क की पुष्टि के लिए आपका स्वास्थ्य कोड है। यह 10 मिनट तक मान्य है। इसे किसी से साझा न करें।",
  },
  PASSWORD_CHANGED: {
    en: "Your Swasthya password was changed on {date} at {time}. If this was not you, use Forgot password at once and tell your hospital admin.",
    hi: "आपका स्वास्थ्य पासवर्ड {date} को {time} बजे बदला गया। यदि यह आपने नहीं किया, तो तुरंत Forgot password का उपयोग करें और अपने अस्पताल के एडमिन को बताएँ।",
  },
  CONTACT_CHANGED: {
    en: "The {what} for your Swasthya sign-in was changed on {date} at {time}. This one no longer signs in. If this was not you, tell your hospital admin at once.",
    hi: "आपके स्वास्थ्य साइन-इन का {what} {date} को {time} बजे बदला गया। अब इससे साइन-इन नहीं होगा। यदि यह आपने नहीं किया, तो तुरंत अपने अस्पताल के एडमिन को बताएँ।",
  },
  ABHA_LINK_CODE: {
    en: "{hospital}: {code} is the code to link your visits to your ABHA. It is valid for 10 minutes. If you did not ask for this, do not share it with anyone.",
    hi: "{hospital}: आपकी विज़िट को आपके ABHA से जोड़ने का कोड {code} है। यह 10 मिनट तक मान्य है। यदि आपने इसे नहीं माँगा, तो इसे किसी से साझा न करें।",
  },
};

/** Reminder-type messages respect a patient's opt-out; confirmations, report alerts and OTPs do not. */
export const OPT_OUT_APPLIES: TemplateName[] = ["APPOINTMENT_REMINDER", "FOLLOWUP_REMINDER", "CARD_EXPIRY", "FEEDBACK"];

export function render(template: Exclude<TemplateName, "MANUAL">, language: string, vars: Record<string, string | number>): string {
  const lang: Language = language === "hi" ? "hi" : "en";
  return fill(TEMPLATES[template][lang], vars);
}
export const fill = (text: string, vars: Record<string, unknown>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
/** The text to register on a DLT portal: the same words, with every blank as a tagged variable. */
export const dltText = (text: string) => text.replace(/\{(\w+)\}/g, (_, k: string) => `{#${TAG[k] ?? "alphanumeric"}#}`);

const fmt = (d: Date, opts: Intl.DateTimeFormatOptions, lang: string) => d.toLocaleString(lang === "hi" ? "hi-IN" : "en-IN", { timeZone: "Asia/Kolkata", ...opts });
export const fmtDate = (d: Date, lang = "en") => fmt(d, { weekday: "short", day: "numeric", month: "short" }, lang);
export const fmtTime = (d: Date, lang = "en") => fmt(d, { hour: "numeric", minute: "2-digit" }, lang);
