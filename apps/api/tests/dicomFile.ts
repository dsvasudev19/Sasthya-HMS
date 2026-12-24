/** Writes small DICOM files (explicit VR little endian, PS3.10) with made-up contents, so tests need no real images. */
const LONG = new Set(["OB", "OW", "UN", "SQ", "UT"]);
export const element = (group: number, el: number, vr: string, value: string | Buffer): Buffer => {
  let v = typeof value === "string" ? Buffer.from(value, "utf8") : value;
  if (v.length % 2) v = Buffer.concat([v, Buffer.from(vr === "UI" || vr === "OB" ? "\0" : " ")]);
  const h = Buffer.alloc(LONG.has(vr) ? 12 : 8);
  h.writeUInt16LE(group, 0); h.writeUInt16LE(el, 2); h.write(vr, 4, "latin1");
  if (LONG.has(vr)) h.writeUInt32LE(v.length, 8); else h.writeUInt16LE(v.length, 6);
  return Buffer.concat([h, v]);
};
const us = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
export interface Made { sop?: string; study?: string; series?: string; seriesNo?: number; instanceNo?: number; modality?: string; patientId?: string; name?: string; birth?: string; sex?: string; accession?: string; size?: number; spacing?: string; pixel?: (x: number, y: number) => number }
let n = Date.now();
export function dicomFile(o: Made): Buffer {
  const size = o.size ?? 8, sop = o.sop ?? `1.2.826.0.1.${n++}`, px = Buffer.alloc(size * size * 2);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) px.writeUInt16LE(o.pixel ? o.pixel(x, y) : (x * y) % 4096, (y * size + x) * 2);
  const meta = Buffer.concat([element(2, 1, "OB", Buffer.from([0, 1])), element(2, 2, "UI", "1.2.840.10008.5.1.4.1.1.2"), element(2, 3, "UI", sop), element(2, 0x10, "UI", "1.2.840.10008.1.2.1"), element(2, 0x12, "UI", "1.2.826.0.1.1")]);
  const len = Buffer.alloc(4); len.writeUInt32LE(meta.length);
  const s = (g: number, e: number, vr: string, v?: string) => (v === undefined ? Buffer.alloc(0) : element(g, e, vr, v));
  return Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), element(2, 0, "UL", len), meta,
    element(8, 5, "CS", "ISO_IR 192"), element(8, 0x16, "UI", "1.2.840.10008.5.1.4.1.1.2"), element(8, 0x18, "UI", sop), element(8, 0x20, "DA", "20260102"), s(8, 0x50, "SH", o.accession), element(8, 0x60, "CS", o.modality ?? "CT"), element(8, 0x103e, "LO", "Axial"),
    s(0x10, 0x10, "PN", o.name), s(0x10, 0x20, "LO", o.patientId), s(0x10, 0x30, "DA", o.birth), s(0x10, 0x40, "CS", o.sex),
    element(0x20, 0xd, "UI", o.study ?? "1.2.826.0.1.7.1"), element(0x20, 0xe, "UI", o.series ?? "1.2.826.0.1.7.2"), element(0x20, 0x11, "IS", String(o.seriesNo ?? 1)), element(0x20, 0x13, "IS", String(o.instanceNo ?? 1)),
    element(0x28, 2, "US", us(1)), element(0x28, 4, "CS", "MONOCHROME2"), element(0x28, 0x10, "US", us(size)), element(0x28, 0x11, "US", us(size)), s(0x28, 0x30, "DS", o.spacing), element(0x28, 0x100, "US", us(16)), element(0x28, 0x101, "US", us(12)), element(0x28, 0x102, "US", us(11)), element(0x28, 0x103, "US", us(0)),
    element(0x28, 0x1050, "DS", "2048"), element(0x28, 0x1051, "DS", "4096"), element(0x7fe0, 0x10, "OW", px)]);
}
/** A multipart body for app.inject: text fields first, then the file. */
export function upload(name: string, bytes: Buffer, fields: Record<string, string> = {}, type = "application/octet-stream") {
  const b = "----hms-test";
  const text = Object.entries(fields).map(([k, v]) => `--${b}\r\ncontent-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("");
  return { headers: { "content-type": `multipart/form-data; boundary=${b}` }, payload: Buffer.concat([Buffer.from(`${text}--${b}\r\ncontent-disposition: form-data; name="file"; filename="${name}"\r\ncontent-type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]) };
}
