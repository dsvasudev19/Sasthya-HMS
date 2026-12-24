import type { ReactNode } from 'react'

/** What stands beside a sign-in form on a wide screen. Only what is true of the product as it is: no customers, no figures, no promises. */
export default function AuthAside({ title, points, foot }: { title: string; points: { title: string; text: string; icon?: ReactNode }[]; foot?: ReactNode }) {
  return (
    <>
      <h2 className="text-3xl font-semibold leading-tight tracking-tight text-white">{title}</h2>
      <ol className="mt-8 space-y-6">{points.map((p, i) => (
        <li key={p.title} className="flex gap-4"><span className="grid size-9 shrink-0 place-items-center rounded-xl bg-white/10 text-sm font-semibold text-white">{p.icon ?? i + 1}</span><span><span className="block font-semibold text-white">{p.title}</span><span className="mt-0.5 block text-sm leading-relaxed text-sidebar-text">{p.text}</span></span></li>
      ))}</ol>
      {foot && <p className="mt-10 border-t border-white/10 pt-5 text-sm text-sidebar-text">{foot}</p>}
    </>
  )
}
