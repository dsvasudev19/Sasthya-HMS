/**
 * Corrections to fontkit 2, the font reader inside pdfkit, for the scripts of India. Without them a Telugu, Malayalam, Kannada or Gurmukhi word could end the
 * drawing of the whole paper with an error, and some joined letters of Bengali and Kannada came out in their separate forms. With them the letters and their
 * places are the ones HarfBuzz gives, the reference that browsers use: tests/fixtures/shaping.json holds its answers for words of every script we print.
 * The rules are those of the OpenType specification (learn.microsoft.com/typography/opentype/spec: GPOS, GSUB, GDEF; chapter 2, "Lookup table").
 */
type Fn = (...a: never[]) => unknown;
interface Glyph { id: number; codePoints: number[]; isMark: boolean; features: Record<string, boolean> }
interface Flags { flags: { useMarkFilteringSet?: boolean }; keep?: unknown }
interface Lookup { flags: Flags; markFilteringSet?: number }
interface Processor { table: { lookupList: { get(i: number): Lookup } }; glyphIterator: object; coverageIndex(coverage: unknown, glyph: number): number }
interface Font { GDEF?: { markGlyphSetsDef?: { coverage: unknown[] } }; _layoutEngine?: { engine?: { GSUBProcessor?: Processor; GPOSProcessor?: Processor } } }

/** Replaces one function of a library class with one that is given the original. */
const around = (proto: object, name: string, make: (was: (self: object, ...a: unknown[]) => unknown) => (self: object, ...a: unknown[]) => unknown) => {
  const p = proto as Record<string, Fn>, was = p[name]!, now = make((self, ...a) => was.apply(self, a as never[]));
  p[name] = function (this: object, ...a: unknown[]) { return now(this, ...a); } as Fn;
};
const protoWith = (o: object, name: string): object => { let p = o; while (!Object.hasOwn(p, name)) p = Object.getPrototypeOf(p) as object; return p; };

/** The library may be loaded twice, once in each kind of module. */
const mended = new WeakSet<object>();
function mendLibrary(sub: Processor, pos: Processor) {
  // A mark for which this base has no anchor is left for the next table to place.
  const missing = new WeakSet<object>();
  const gpos = protoWith(pos, "applyAnchor");
  if (mended.has(gpos)) return;
  mended.add(gpos);
  around(gpos, "applyAnchor", (was) => (self, mark, base, i) => (base ? was(self, mark, base, i) : missing.add(self)));
  around(gpos, "applyLookup", (was) => (self, type, table) => { missing.delete(self); const done = was(self, type, table); return missing.delete(self) ? false : done; });
  // What stands before a letter is listed from the nearest to the farthest.
  const both = protoWith(sub, "match");
  around(both, "match", (was) => (self, from, sequence, fn, matched) => was(self, from, (from as number) < 0 ? [...(sequence as unknown[])].reverse() : sequence, fn, matched));
  // The form for the beginning of a word is for the beginning of a word only.
  around(protoWith(sub, "applyFeatures"), "applyFeatures", (was) => (self, tags, glyphs, advances) => {
    if ((tags as string[]).includes("init")) (glyphs as Glyph[]).forEach((g, i, all) => { if (i && g.features["init"] && /^[\p{L}\p{M}\p{Cf}]/u.test(String.fromCodePoint(all[i - 1]!.codePoints[0] ?? 32))) delete g.features["init"]; });
    return was(self, tags, glyphs, advances);
  });
  // A rule may look past every mark except those of one set.
  (sub as unknown as { applyLookups(l: [], g: [], p: []): void }).applyLookups([], [], []); // makes an iterator, whose class is not exported
  around(protoWith(sub.glyphIterator, "shouldIgnore"), "shouldIgnore", (was) => (self, glyph) => {
    const keep = (self as { options: Flags }).options.keep;
    return (keep !== undefined && (glyph as Glyph).isMark && sub.coverageIndex(keep, (glyph as Glyph).id) < 0) || was(self, glyph);
  });
}

/** Call once for each font that is opened. */
export function mendShaping(opened: unknown) {
  const font = opened as Font, engine = font._layoutEngine?.engine;
  if (!engine?.GSUBProcessor || !engine.GPOSProcessor) return;
  mendLibrary(engine.GSUBProcessor, engine.GPOSProcessor);
  const sets = font.GDEF?.markGlyphSetsDef?.coverage;
  if (sets) for (const { table: { lookupList: list } } of [engine.GSUBProcessor, engine.GPOSProcessor]) {
    const get = list.get.bind(list);
    list.get = (i) => { const l = get(i); if (l.flags.flags.useMarkFilteringSet) l.flags.keep = sets[l.markFilteringSet!]; return l; };
  }
}
