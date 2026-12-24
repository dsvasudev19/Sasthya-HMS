export const MAX_BYTES = 10 * 1024 * 1024
/** Sharp enough to read a doctor's handwriting, small enough to send over a slow line: the smallest picture the camera offers with a long side of at least 2000. */
export function bestSize(sizes: string[]): string | undefined {
  const known = sizes.map((s) => { const m = /^(\d+)x(\d+)$/.exec(s); return m ? { s, long: Math.max(+m[1]!, +m[2]!) } : null }).filter((x) => x !== null).sort((a, b) => a.long - b.long)
  return (known.find((x) => x.long >= 2000) ?? known[known.length - 1])?.s
}
