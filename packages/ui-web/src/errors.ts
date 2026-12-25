type Issue = { path?: (string | number)[]; message: string }
const issuesOf = (error: unknown) => (error as { body?: { issues?: Issue[] } } | null)?.body?.issues
/** What the server said about one box of a form, to show beside that box. */
export const fieldError = (error: unknown, ...path: string[]): string | null => issuesOf(error)?.find((i) => path.includes(String(i.path?.[0] ?? '')))?.message ?? null
/** The error to show under the form: nothing when every part of it is already beside its box. */
export function restOf(error: unknown, ...shown: string[]): unknown {
  const issues = issuesOf(error)
  return issues?.length && issues.every((i) => shown.includes(String(i.path?.[0] ?? ''))) ? null : error
}
