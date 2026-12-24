/**
 * A clock that can be set, for this process only. The demonstration hospital is built by the API itself, one day after another, so that numbering,
 * tax, stock and money come from the same code as in a real one. The API asks the clock for the time, so the clock has to say the day being built.
 */
const Real = Date;
let offset = 0;
class Shifted extends Real {
  constructor(...a: unknown[]) { if (a.length === 0) super(Real.now() + offset); else super(...(a as [number])); }
  static override now() { return Real.now() + offset; }
}
export const realNow = () => Real.now();
export function setClock(at: number) { offset = at - Real.now(); globalThis.Date = Shifted as unknown as DateConstructor; }
export function resetClock() { offset = 0; globalThis.Date = Real; }
