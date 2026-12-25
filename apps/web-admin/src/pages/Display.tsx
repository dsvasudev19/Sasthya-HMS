import clsx from 'clsx'
import { Volume2, WifiOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { callKey, sentences, toAnnounce, type Called } from '../lib/callout'

interface Board { hospital: string; branch: string | null; screen: string; language: 'EN' | 'HI' | 'BOTH'; at: string; now: Called[]; waiting: { token: number; doctor: string | null; room: string | null; name?: string }[] }
const KEY = 'hms.display.key', EVERY = 5_000, STALE = 30_000, TOO_OLD = 5 * 60_000
const WORDS = { now: ['Now calling', 'अभी बुलाया गया'], next: ['Waiting', 'प्रतीक्षा में'], none: ['Please wait. Your token will be called here.', 'कृपया प्रतीक्षा करें। आपका टोकन यहाँ बुलाया जाएगा।'], any: ['Any doctor', 'कोई भी डॉक्टर'] } as const
const say = (w: keyof typeof WORDS, l: Board['language']) => (l === 'EN' ? WORDS[w][0] : l === 'HI' ? WORDS[w][1] : `${WORDS[w][0]} · ${WORDS[w][1]}`)

/** The link that was opened on this TV. Kept, so that it finds its way back after the power goes, even if the address was lost. */
function readKey(): string | null {
  const here = window.location.hash.slice(1)
  try { if (here) localStorage.setItem(KEY, here); return here || localStorage.getItem(KEY) } catch { return here || null }
}

// ── sound ──
let audio: AudioContext | null = null
/** Two soft notes, so that people look up before the words begin. */
function chime(): Promise<void> {
  if (!audio || audio.state !== 'running') return Promise.resolve()
  const t = audio.currentTime
  for (const [i, f] of [659, 523].entries()) { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0, t + i * 0.35); g.gain.linearRampToValueAtTime(0.25, t + i * 0.35 + 0.03); g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.35 + 0.7); o.connect(g).connect(audio.destination); o.start(t + i * 0.35); o.stop(t + i * 0.35 + 0.75) }
  return new Promise((r) => setTimeout(r, 1000))
}
/** Says one sentence with a voice of its language. A TV without such a voice stays with the chime rather than reading Hindi with an English voice. */
function speak(s: { lang: string; text: string }): Promise<void> {
  const synth = window.speechSynthesis, voice = synth?.getVoices().filter((v) => v.lang.replace('_', '-').slice(0, 2) === s.lang.slice(0, 2)).sort((a, b) => Number(b.lang.replace('_', '-') === s.lang) - Number(a.lang.replace('_', '-') === s.lang))[0]
  if (!voice) return Promise.resolve()
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance(s.text); u.lang = voice.lang; u.voice = voice; u.rate = 0.9
    const t = setTimeout(() => { synth.cancel(); done() }, 15_000), end = () => { clearTimeout(t); done() } // some TVs never say that they have finished
    u.onend = end; u.onerror = end; synth.speak(u)
  })
}

/** A TV that belongs to no hospital yet: it shows a code, and starts by itself once an administrator has typed that code in the app. */
function Join({ shell, ended, onKey }: { shell: string; ended: boolean; onKey: (key: string) => void }) {
  const [code, setCode] = useState(''), [down, setDown] = useState(false)
  useEffect(() => {
    let stop = false, timer = 0, token = '', until = 0
    const ask = async () => {
      let next = 3_000
      try {
        if (!token || Date.now() > until) {
          const r = await fetch('/api/public/display-pairings', { method: 'POST', headers: { 'x-requested-with': 'hms' }, credentials: 'omit', signal: AbortSignal.timeout(10_000) })
          if (!r.ok) throw new Error(String(r.status))
          const b = (await r.json()) as { code: string; token: string; expiresAt: string }
          token = b.token; until = Date.now() + 9.5 * 60_000; setCode(b.code)
        } else {
          const r = await fetch('/api/public/display-pairings', { headers: { authorization: `Pairing ${token}` }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10_000) })
          if (r.status === 404) { token = ''; next = 0 } else if (!r.ok) throw new Error(String(r.status))
          else { const b = (await r.json()) as { key?: string }; if (b.key && !stop) return onKey(b.key) }
        }
        setDown(false)
      } catch { setDown(true); next = 15_000 }
      if (!stop) timer = window.setTimeout(() => void ask(), next)
    }
    void ask()
    return () => { stop = true; clearTimeout(timer) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <main className={clsx(shell, 'items-center justify-center gap-8 p-10 text-center')}>
      <h1 className="text-4xl font-semibold">{ended ? 'This screen was ended. Join it again?' : 'Join this screen to your hospital'}</h1>
      <p className="font-mono text-8xl font-bold tracking-[0.15em]" aria-label={code ? `Code ${code.split('').join(' ')}` : undefined}>{code ? `${code.slice(0, 3)} ${code.slice(3)}` : '··· ···'}</p>
      <p className="max-w-3xl text-xl leading-relaxed text-white/80">In Swasthya, an administrator opens <b>Waiting-room screens</b>, presses <b>Add a screen</b> and types this code. The screen then starts by itself.</p>
      {down && <p role="status" className="flex items-center gap-3 text-lg text-amber-300"><WifiOff size={22} />No connection. Trying again…</p>}
    </main>
  )
}

/**
 * The waiting-room screen: tokens, doctors and rooms, for a TV that nobody touches for days. It is joined with a code or opened by its own link, holds no staff sign-in and never
 * leads to the rest of the app. It asks again every few seconds, finds its way back after a lost connection, and says so plainly when what it shows is old.
 */
export default function Display() {
  const [key, setKey] = useState(readKey), [board, setBoard] = useState<Board | null>(null), [got, setGot] = useState(0), [ended, setEnded] = useState(false), [now, setNow] = useState(() => Date.now()), [loud, setLoud] = useState(false), [fresh, setFresh] = useState<string[]>([])
  const heard = useRef<Set<string> | null>(null), queue = useRef<Promise<void>>(Promise.resolve()), idle = useRef(true)

  useEffect(() => {
    document.documentElement.classList.remove('dark'); document.title = 'Waiting room'
    // Letters grow with the screen, so that the back row reads a small TV and a large one alike.
    const size = () => { document.documentElement.style.fontSize = `${Math.min(48, Math.max(13, Math.min(window.innerWidth / 92, window.innerHeight / 50)))}px` }
    size(); window.addEventListener('resize', size)
    const t = setInterval(() => setNow(Date.now()), 1000)
    let lock: { release: () => Promise<void> } | null = null
    const awake = () => { if (document.visibilityState === 'visible') void (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen').then((l) => { lock = l }).catch(() => undefined) }
    awake(); document.addEventListener('visibilitychange', awake)
    // A browser plays no sound until somebody has touched it once.
    const touch = () => { try { audio ??= new AudioContext(); void audio.resume().then(() => setLoud(true)); window.speechSynthesis?.getVoices() } catch { setLoud(true) } }
    window.addEventListener('pointerdown', touch); window.addEventListener('keydown', touch)
    try { audio ??= new AudioContext(); if (audio.state === 'running') setLoud(true) } catch { /* no sound on this TV */ }
    return () => { window.removeEventListener('resize', size); clearInterval(t); void lock?.release().catch(() => undefined); document.removeEventListener('visibilitychange', awake); window.removeEventListener('pointerdown', touch); window.removeEventListener('keydown', touch) }
  }, [])

  useEffect(() => {
    if (!key) return
    let stop = false, timer = 0, fails = 0
    const began = Date.now()
    const look = async () => {
      let next = EVERY
      try {
        const r = await fetch('/api/public/display', { headers: { authorization: `Display ${key}` }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(10_000) })
        if (r.status === 401) { setEnded(true); setBoard(null); next = 5 * 60_000 } // looks again now and then, in case it was a mistake
        else if (!r.ok) throw new Error(String(r.status))
        else {
          const b = (await r.json()) as Board
          if (stop) return
          fails = 0; setEnded(false); setBoard(b); setGot(Date.now()); idle.current = b.now.length + b.waiting.length === 0
          // What was called before the screen came on is shown, not announced.
          heard.current ??= new Set(b.now.map(callKey))
          const calls = toAnnounce(b.now, heard.current)
          for (const c of calls) {
            heard.current.add(callKey(c)); setFresh((f) => [...f, callKey(c)]); setTimeout(() => setFresh((f) => f.filter((x) => x !== callKey(c))), 20_000)
            queue.current = queue.current.then(async () => { await chime(); if (audio?.state === 'running') for (const s of sentences(c, b.language)) await speak(s) }).catch(() => undefined)
          }
          if (heard.current.size > 2000) heard.current = new Set(b.now.map(callKey))
          // Once a day, with nobody waiting, it loads itself afresh and so picks up new versions.
          if (Date.now() - began > 20 * 3600_000 && idle.current) return window.location.reload()
        }
      } catch { fails++; next = Math.min(30_000, EVERY * fails) }
      if (!stop) timer = window.setTimeout(() => void look(), next)
    }
    void look()
    const online = () => { clearTimeout(timer); void look() }
    window.addEventListener('online', online)
    return () => { stop = true; clearTimeout(timer); window.removeEventListener('online', online) }
  }, [key])

  const age = now - got, stale = !!board && age > STALE, old = !board || age > TOO_OLD
  const time = new Date(now).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }), day = new Date(now).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })
  const shell = 'flex h-screen flex-col overflow-hidden bg-[#0b1a33] text-white'
  if (!key || ended) return <Join shell={shell} onKey={(k) => { try { localStorage.setItem(KEY, k) } catch { /* it joins again after a restart */ } window.history.replaceState(null, '', '/display'); heard.current = null; setEnded(false); setKey(k) }} ended={ended} />
  const l = board?.language ?? 'BOTH'
  const lines = new Map<string, { doctor: string | null; room: string | null; tokens: { token: number; name?: string }[] }>()
  for (const w of board?.waiting ?? []) { const k = w.doctor ?? ''; if (!lines.has(k)) lines.set(k, { doctor: w.doctor, room: w.room, tokens: [] }); lines.get(k)!.tokens.push(w) }
  const calls = board?.now ?? [], few = calls.length <= 2
  return (
    <div className={shell}>
      <header className="flex items-center justify-between gap-6 border-b border-white/15 px-8 py-4">
        <div className="min-w-0"><h1 className="truncate text-3xl font-semibold tracking-tight">{board?.hospital ?? 'Waiting room'}</h1><p className="truncate text-lg text-white/70">{[board?.branch, board?.screen].filter(Boolean).join(', ')}</p></div>
        <div className="shrink-0 text-right"><p className="text-3xl font-semibold tabular-nums">{time}</p><p className="text-lg text-white/70">{day}</p></div>
      </header>
      {old ? (
        <main className="grid flex-1 place-items-center p-10 text-center"><div><WifiOff className="mx-auto mb-4 text-amber-300" size={56} aria-hidden /><p className="text-3xl font-semibold">{got ? 'No connection. Please ask at the front desk.' : 'Connecting…'}</p>{got > 0 && <p className="mt-3 text-2xl text-white/80" lang="hi">कृपया रिसेप्शन पर पूछें।</p>}</div></main>
      ) : (
        <main className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] portrait:grid-cols-1 portrait:grid-rows-[1.2fr_1fr]">
          <section aria-live="polite" className="flex min-h-0 flex-col p-8">
            <h2 className="mb-5 text-2xl font-semibold text-teal-300">{say('now', l)}</h2>
            {calls.length === 0 ? <p className="my-auto text-center text-3xl leading-relaxed text-white/80">{(l === 'BOTH' ? WORDS.none : [WORDS.none[l === 'HI' ? 1 : 0]]).map((x) => <span key={x} className="block">{x}</span>)}</p> : (
              <ul className={clsx('grid min-h-0 flex-1 gap-5', few ? 'grid-cols-1 content-start' : 'grid-cols-2 content-start')}>{calls.slice(0, 8).map((c) => { const hot = fresh.includes(callKey(c)); return (
                <li key={callKey(c)} className={clsx('flex items-center gap-7 rounded-3xl px-8 transition-colors duration-700', few ? 'py-8' : 'py-5', hot ? 'bg-amber-300 text-[#0b1a33]' : 'bg-white/10')}>
                  <span className={clsx('font-bold leading-none tabular-nums tracking-tight', few ? 'text-[9rem]' : 'text-8xl')}>{c.token}</span>
                  <span className="min-w-0">{c.name && <span className="block truncate text-3xl font-semibold">{c.name}</span>}<span className={clsx('block truncate', few ? 'text-4xl' : 'text-2xl', !c.name && 'font-semibold')}>{c.doctor ?? say('any', l)}</span>{c.room && <span className={clsx('mt-1 block truncate font-semibold', few ? 'text-4xl' : 'text-2xl', !hot && 'text-teal-300')}>{c.room}</span>}</span>
                </li>
              ) })}</ul>
            )}
          </section>
          <section className="flex min-h-0 flex-col overflow-hidden border-l border-white/15 bg-black/20 p-8 portrait:border-l-0 portrait:border-t">
            <h2 className="mb-5 text-2xl font-semibold text-white/85">{say('next', l)}</h2>
            <div className="space-y-6">{[...lines.values()].map((x) => { const most = lines.size > 3 ? 5 : 10; return (
              <div key={x.doctor ?? ''}><h3 className="truncate text-xl text-white/75">{x.doctor ?? say('any', l)}{x.room ? `, ${x.room}` : ''}</h3>
                <ol className="mt-2 flex flex-wrap items-center gap-3">{x.tokens.slice(0, most).map((t) => <li key={t.token} className="rounded-2xl bg-white/10 px-5 py-2 text-3xl font-semibold tabular-nums">{t.token}{t.name && <span className="ml-3 text-xl font-normal text-white/80">{t.name}</span>}</li>)}{x.tokens.length > most && <li className="text-xl text-white/70">+{x.tokens.length - most}</li>}</ol></div>
            ) })}{lines.size === 0 && <p className="text-xl text-white/60">-</p>}</div>
          </section>
        </main>
      )}
      {stale && !old && <p role="status" className="flex items-center justify-center gap-3 bg-amber-300 px-6 py-2 text-xl font-semibold text-[#0b1a33]"><WifiOff size={24} />No connection. This was true at {new Date(got).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })}.</p>}
      {!loud && !old && <p className="flex items-center justify-center gap-3 bg-white/10 px-6 py-2 text-lg text-white/85"><Volume2 size={22} />Press any key on the remote, or touch the screen, to turn the sound on.</p>}
    </div>
  )
}
