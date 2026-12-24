import { dltText, TEMPLATES } from "./templates";

// `pnpm --filter @hms/notifications templates`: every text to register on the DLT portal, and a file to put the approved numbers in.
const file: Record<string, Record<string, { id: string }>> = {};
for (const [name, langs] of Object.entries(TEMPLATES)) for (const [lang, text] of Object.entries(langs)) {
  console.log(`${name} (${lang})\n  ${dltText(text)}\n`);
  (file[name] ??= {})[lang] = { id: "" };
}
console.log(`Put the approved template numbers in a file like this and name it in SMS_DLT_TEMPLATES:\n${JSON.stringify(file, null, 2)}`);
