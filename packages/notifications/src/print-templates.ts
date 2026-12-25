import { dltText, LANGUAGES, TEMPLATES } from "./templates";
import { WHATSAPP_TEMPLATES, whatsappText, type WhatsappTemplate } from "./whatsapp";

// `pnpm --filter @hms/notifications templates`: every text to register on the DLT portal, and a file to put the approved numbers in.
const file: Record<string, Record<string, { id: string }>> = {};
for (const [name, langs] of Object.entries(TEMPLATES)) for (const [lang, text] of Object.entries(langs)) {
  console.log(`${name} (${lang})\n  ${dltText(text)}\n`);
  (file[name] ??= {})[lang] = { id: "" };
}
console.log(`Put the approved template numbers in a file like this and name it in SMS_DLT_TEMPLATES:\n${JSON.stringify(file, null, 2)}`);

console.log("\nWhatsApp: create each of these in WhatsApp Manager, word for word and under the same name, and wait for Meta to approve it.\n");
for (const [key, t] of Object.entries(WHATSAPP_TEMPLATES)) for (const { code } of LANGUAGES) if (key !== "OWNER_SUMMARY" || code === "en")
  console.log(`${t.name} (${code}), ${t.category.toLowerCase()}${t.document ? ", header: document (PDF)" : ""}\n  ${whatsappText(key as WhatsappTemplate, code)}\n  ${t.params.map((p, i) => `{{${i + 1}}} ${p}`).join(", ")}\n`);
