import dicomParser from 'dicom-parser'

/**
 * Turns one picture of a DICOM file into numbers a canvas can show. For looking, not for reporting from.
 * Read: uncompressed pictures (little and big endian), RLE, and 8-bit baseline JPEG, which the browser itself decodes.
 */
export interface Picture {
  rows: number; columns: number; frames: number
  /** One value per pixel for a grey picture, after the rescale of the machine; red, green, blue and alpha for a colour one. */
  grey: Float32Array | null; colour: Uint8ClampedArray | null
  low: number; high: number; center: number; width: number; inverted: boolean
  /** Millimetres between pixels, down and across. Null when the file does not give a calibrated distance, and then nothing can be measured. */
  spacing: [number, number] | null
  modality: string | null
}
const UNREADABLE: Record<string, string> = {
  '1.2.840.10008.1.2.1.99': 'deflated', '1.2.840.10008.1.2.4.51': '12-bit JPEG', '1.2.840.10008.1.2.4.57': 'JPEG Lossless', '1.2.840.10008.1.2.4.70': 'JPEG Lossless', '1.2.840.10008.1.2.4.80': 'JPEG-LS', '1.2.840.10008.1.2.4.81': 'JPEG-LS',
  '1.2.840.10008.1.2.4.90': 'JPEG 2000', '1.2.840.10008.1.2.4.91': 'JPEG 2000', '1.2.840.10008.1.2.4.201': 'High-Throughput JPEG 2000', '1.2.840.10008.1.2.4.202': 'High-Throughput JPEG 2000', '1.2.840.10008.1.2.4.203': 'High-Throughput JPEG 2000',
}
const RLE = '1.2.840.10008.1.2.5', JPEG = '1.2.840.10008.1.2.4.50', BIG = '1.2.840.10008.1.2.2', PLAIN = ['1.2.840.10008.1.2', '1.2.840.10008.1.2.1', BIG]
export class CannotShow extends Error {}

/** PS3.5, annex G: byte runs, one segment for each byte of each sample, the most significant first. */
function unRle(b: Uint8Array, pixels: number, bytesPerSample: number, samples: number): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), segments = v.getUint32(0, true), out = new Uint8Array(pixels * bytesPerSample * samples)
  if (segments !== bytesPerSample * samples) throw new CannotShow('This picture is stored in a way this viewer cannot read.')
  for (let s = 0; s < segments; s++) {
    let i = v.getUint32(4 + s * 4, true), n = 0
    const end = s + 1 < segments ? v.getUint32(8 + s * 4, true) : b.length, sample = Math.floor(s / bytesPerSample), byte = bytesPerSample - 1 - (s % bytesPerSample)
    const put = (x: number) => { if (n < pixels) out[(n++ * samples + sample) * bytesPerSample + byte] = x }
    while (i < end && n < pixels) { const c = v.getInt8(i++); if (c >= 0) for (let k = 0; k <= c && i < end; k++) put(b[i++]!); else if (c !== -128) { const x = b[i++]!; for (let k = 0; k <= -c; k++) put(x) } }
  }
  return out
}

export async function readPicture(bytes: Uint8Array, frame = 0): Promise<Picture> {
  let ds: dicomParser.DataSet
  try { ds = dicomParser.parseDicom(bytes) } catch { throw new CannotShow('This file could not be read. Download it and open it in a DICOM viewer.') }
  const syntax = ds.string('x00020010') ?? '1.2.840.10008.1.2', px = ds.elements.x7fe00010
  if (UNREADABLE[syntax] || (!PLAIN.includes(syntax) && syntax !== RLE && syntax !== JPEG)) throw new CannotShow(`This picture is compressed as ${UNREADABLE[syntax] ?? 'a format'} that this viewer cannot show. Download it, or open it in the archive's viewer.`)
  const rows = ds.uint16('x00280010') ?? 0, columns = ds.uint16('x00280011') ?? 0, samples = ds.uint16('x00280002') ?? 1, bits = ds.uint16('x00280100') ?? 0, stored = ds.uint16('x00280101') ?? bits, signed = ds.uint16('x00280103') === 1
  const kind = (ds.string('x00280004') ?? 'MONOCHROME2').trim(), planar = ds.uint16('x00280006') === 1, frames = Math.max(1, ds.intString('x00280008') ?? 1)
  if (!px || !rows || !columns) throw new CannotShow('This file holds no picture. It may be a report or a list of settings.')
  if (![8, 16].includes(bits) || ![1, 3].includes(samples) || kind === 'PALETTE COLOR') throw new CannotShow('This kind of picture cannot be shown here. Download it, or open it in the archive\'s viewer.')
  const pixels = rows * columns, each = bits / 8, size = pixels * samples * each
  const numbers = (tag: string) => (ds.string(tag) ?? '').split('\\').map(Number).filter((n) => Number.isFinite(n))

  let raw: Uint8Array, rgba: Uint8ClampedArray | null = null
  if (px.encapsulatedPixelData) {
    const parts = px.fragments?.length ?? 0
    const one = px.basicOffsetTable?.length ? dicomParser.readEncapsulatedImageFrame(ds, px, frame) : frames === 1 ? dicomParser.readEncapsulatedPixelDataFromFragments(ds, px, 0, parts) : parts === frames ? dicomParser.readEncapsulatedPixelDataFromFragments(ds, px, frame) : dicomParser.readEncapsulatedImageFrame(ds, px, frame, dicomParser.createJPEGBasicOffsetTable(ds, px))
    if (syntax === JPEG) {
      const bmp = await createImageBitmap(new Blob([one.slice() as BlobPart], { type: 'image/jpeg' })).catch(() => { throw new CannotShow('The picture inside this file is damaged.') })
      const c = document.createElement('canvas'); c.width = columns; c.height = rows
      const g = c.getContext('2d')!; g.drawImage(bmp, 0, 0); rgba = g.getImageData(0, 0, columns, rows).data
      raw = new Uint8Array(0)
    } else raw = unRle(one, pixels, each, samples)
  } else {
    const at = px.dataOffset + frame * size
    if (at + size > bytes.length) throw new CannotShow('This file is cut short.')
    raw = bytes.slice(at, at + size)
    if (syntax === BIG && each === 2) for (let i = 0; i < raw.length; i += 2) { const t = raw[i]!; raw[i] = raw[i + 1]!; raw[i + 1] = t }
  }

  const given = ds.string('x00280030') ? numbers('x00280030') : [], detector = ds.string('x00181164') ? numbers('x00181164') : []
  // On an X-ray the distance at the detector is larger than in the patient. If that is all the file gives (PS3.3, 10.7.1.3), there is no true distance to measure with.
  const onDetector = detector.length === 2 && given.length === 2 && given[0] === detector[0] && given[1] === detector[1] && !ds.string('x00280a02')
  const spacing: [number, number] | null = given.length === 2 && given[0]! > 0 && given[1]! > 0 && !onDetector ? [given[0]!, given[1]!] : null
  const base = { rows, columns, frames, spacing, modality: ds.string('x00080060') ?? null }

  if (samples === 3) {
    const out = rgba ?? new Uint8ClampedArray(pixels * 4)
    if (!rgba) for (let i = 0; i < pixels; i++) {
      const s = planar && syntax !== RLE ? [raw[i]!, raw[i + pixels]!, raw[i + 2 * pixels]!] : [raw[i * 3]!, raw[i * 3 + 1]!, raw[i * 3 + 2]!]
      const [y, b, r] = s as [number, number, number]
      if (kind.startsWith('YBR_FULL')) { out[i * 4] = y + 1.402 * (r - 128); out[i * 4 + 1] = y - 0.344136 * (b - 128) - 0.714136 * (r - 128); out[i * 4 + 2] = y + 1.772 * (b - 128) } else { out[i * 4] = y; out[i * 4 + 1] = b; out[i * 4 + 2] = r }
      out[i * 4 + 3] = 255
    }
    return { ...base, grey: null, colour: out, low: 0, high: 255, center: 128, width: 256, inverted: false }
  }
  const slope = numbers('x00281053')[0] || 1, intercept = numbers('x00281052')[0] ?? 0, grey = new Float32Array(pixels), v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), mask = stored >= 16 ? 0xffff : (1 << stored) - 1, sign = 1 << (stored - 1)
  let low = Infinity, high = -Infinity
  for (let i = 0; i < pixels; i++) {
    let x = rgba ? rgba[i * 4]! : (each === 1 ? raw[i]! : v.getUint16(i * 2, true)) & mask
    if (signed && x & sign) x -= mask + 1
    const y = x * slope + intercept; grey[i] = y; if (y < low) low = y; if (y > high) high = y
  }
  const [c, w] = [numbers('x00281050')[0], numbers('x00281051')[0]]
  return { ...base, grey, colour: null, low, high, center: ds.string('x00281050') && c !== undefined ? c : (low + high) / 2, width: ds.string('x00281051') && w && w >= 1 ? w : Math.max(1, high - low), inverted: kind === 'MONOCHROME1' }
}

/** PS3.3, C.11.2.1.2.1: the linear window. */
export function paint(p: Picture, center: number, width: number, flip: boolean): ImageData {
  const img = new ImageData(p.columns, p.rows), out = img.data, dark = p.inverted !== flip
  if (p.colour) { out.set(p.colour); if (flip) for (let i = 0; i < out.length; i += 4) { out[i] = 255 - out[i]!; out[i + 1] = 255 - out[i + 1]!; out[i + 2] = 255 - out[i + 2]! } return img }
  const w = Math.max(1, width), from = center - 0.5 - (w - 1) / 2, k = 255 / Math.max(1e-6, w - 1)
  for (let i = 0; i < p.grey!.length; i++) { const x = p.grey![i]!, y = w <= 1 ? (x > from ? 255 : 0) : Math.max(0, Math.min(255, (x - from) * k)), g = dark ? 255 - y : y; out[i * 4] = g; out[i * 4 + 1] = g; out[i * 4 + 2] = g; out[i * 4 + 3] = 255 }
  return img
}
