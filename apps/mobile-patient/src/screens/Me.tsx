import { useEffect, useState } from 'react'
import { longDate, stamp, useAction, useData, useWaiting, type Core } from '@hms/mobile-core'
import { Button, Card, Chips, Confirm, Field, Heading, LinkRow, Muted, Note, Row, Screen, Sheet, T, Tag, Toggle } from '@hms/ui-native'
import { Show, useGo } from '../bits'
import { api, core, post } from '../core'
import { useMe } from '../session'
import type { Phone, Request } from '../types'

export default function Me({ lock }: { lock: { state: { on: boolean; possible: boolean } | null; change: (on: boolean) => Promise<void> } }) {
  const { me, t, err, lang, setLang, refresh, signOut } = useMe(), nav = useGo(), act = useAction(), { entries } = useWaiting(core)
  const [leaving, setLeaving] = useState(false), [push, setPush] = useState<Awaited<ReturnType<Core['push']['status']>> | null>(null)
  useEffect(() => { void core.push.status().then(setPush) }, [])
  const remind = (on: boolean) => act.run(async () => { await api('/patient/preferences', { method: 'PATCH', body: JSON.stringify({ reminderOptOut: !on }) }); await refresh() }, 'remind')
  return (
    <Screen onRefresh={refresh}>
      <Card><T size="sub" bold>{me.identity.name ?? me.identity.phone ?? ''}</T><Muted>{me.identity.phone ?? ''}</Muted></Card>
      <Card><Chips label={t('language')} value={lang} onChange={setLang} options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी' }]} /></Card>
      {me.hospitals.length ? <><Heading>{t('messages')}</Heading><Card><Toggle label={t('reminders')} sub={t('remindersSub')} value={!me.reminderOptOut} disabled={!!act.busy} onChange={(v) => void remind(v)} />{act.error ? <Note tone="bad">{err(act.error)}</Note> : null}{me.notifications === false ? null : push === 'off' ? <Muted>{t('pushOff')}</Muted> : push === 'not-asked' ? <Button small kind="ghost" title={t('pushOn')} onPress={() => void core.push.register(true).then(async () => setPush(await core.push.status()))} /> : null}</Card></> : null}
      <Heading>{t('safety')}</Heading>
      <Card><Toggle label={t('lock')} sub={t(lock.state?.possible ? 'lockSub' : 'lockNone')} value={!!lock.state?.on} disabled={!lock.state?.possible} onChange={(v) => void lock.change(v)} /></Card>
      <LinkRow icon="phone-portrait" title={t('phones')} sub={t('phonesSub')} onPress={() => nav.open({ at: 'phones' })} />
      <LinkRow icon="shield-checkmark" title={t('privacy')} onPress={() => nav.open({ at: 'privacy' })} />
      <LinkRow icon="mail" title={t('requests')} onPress={() => nav.open({ at: 'requests' })} />
      <Button kind="ghost" icon="log-out" title={t('signOut')} onPress={() => setLeaving(true)} />
      <LinkRow icon="trash" title={t('deleteAccount')} sub={t('deleteAccountSub')} onPress={() => nav.open({ at: 'deleteAccount' })} />
      {leaving ? <Confirm title={t('signOutAsk')} yes={t('signOut')} no={t('stay')} danger={entries.length > 0} busy={act.busy === 'out'} onYes={() => void act.run(signOut, 'out')} onNo={() => setLeaving(false)}>{entries.length ? t('signOutFiles', { n: entries.length }) : t('signOutSub')}</Confirm> : null}
    </Screen>
  )
}

export function Phones() {
  const { t, err, lang } = useMe(), d = useData<Phone[]>(core, '/patient/sessions', { save: false }), act = useAction(), [end, setEnd] = useState<Phone | null>(null)
  const go = () => act.run(async () => { await api(`/patient/sessions/${end!.id}`, { method: 'DELETE' }); setEnd(null); await d.reload() })
  return (
    <Screen onRefresh={d.reload}>
      <Show d={d}>{(l) => <>{l.map((p) => <Card key={p.id}><Row between><T bold>{p.device ?? t('aPhone')}</T>{p.current ? <Tag tone="good" label={t('thisPhone')} /> : null}</Row><Muted>{t('phoneTimes', { since: longDate(p.signedInAt, lang), used: stamp(p.lastUsedAt, core.client.now(), lang) })}</Muted>{!p.current ? <Button small kind="danger" title={t('endIt')} onPress={() => { act.clear(); setEnd(p) }} /> : null}</Card>)}</>}</Show>
      {end ? <Confirm title={t('endAsk', { device: end.device ?? t('aPhone') })} yes={t('endIt')} no={t('cancel')} danger busy={!!act.busy} error={act.error ? err(act.error) : null} onYes={() => void go()} onNo={() => setEnd(null)} /> : null}
    </Screen>
  )
}

/** Deleting the account from inside the app, at once. A code to the person's own number shows that it is them; the hospitals keep the medical record. */
export function DeleteAccount() {
  const { me, t, err, accountDeleted } = useMe(), act = useAction(), nav = useGo()
  const [sent, setSent] = useState(false), [code, setCode] = useState(''), [dev, setDev] = useState<string | null>(null), [sure, setSure] = useState(false), [gone, setGone] = useState<{ keptForWork: boolean; hospitals: { name: string; phone: string | null }[] } | null>(null)
  const send = () => act.run(async () => { const r = await post<{ devCode?: string }>('/patient/otp/request', { phone: me.identity.phone }); setSent(true); setCode(''); setDev(r.devCode ?? null) }, 'send')
  const remove = () => act.run(async () => { const r = await post<{ keptForWork: boolean; hospitals: { name: string; phone: string | null }[] }>('/patient/account/delete', { code }); setSure(false); setGone(r) }, 'delete')
  const where = (gone?.hospitals ?? me.hospitals).map((h) => <T key={h.name}>{h.phone ? `${h.name}: ${h.phone}` : h.name}</T>)
  if (gone) return <Screen foot={<Button title={t('close')} onPress={() => void accountDeleted()} />}><Note tone="good">{t('accountGone')}</Note>{gone.keptForWork ? <Note tone="info">{t('keptForWork')}</Note> : null}{where.length ? <Card><T bold>{t('hospitalKeeps')}</T><T>{t('hospitalKeepsSub')}</T>{where}</Card> : null}</Screen>
  return (
    <Screen>
      <Card><T bold>{t('whatGoes')}</T><T>{t('whatGoesSub')}</T></Card>
      <Card><T bold>{t('hospitalKeeps')}</T><T>{t('hospitalKeepsSub')}</T>{where}{me.hospitals.length ? <Button small kind="ghost" title={t('requests')} onPress={() => nav.open({ at: 'requests' })} /> : null}</Card>
      {sent ? <><Muted>{t('codeSent', { phone: me.identity.phone ?? '' })}</Muted><Field label={t('code')} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={6} value={code} onChangeText={(x) => { act.clear(); setCode(x.replace(/\D/g, '')) }} />{__DEV__ && dev ? <Muted>{dev}</Muted> : null}</> : <Muted>{t('deleteCodeWhy')}</Muted>}
      {act.error && !sure ? <Note tone="bad">{err(act.error)}</Note> : null}
      {sent ? <><Button kind="danger" title={t('deleteAccount')} disabled={code.length !== 6} onPress={() => { act.clear(); setSure(true) }} /><Button kind="quiet" title={t('codeAgain')} loading={act.busy === 'send'} onPress={() => void send()} /></> : <Button title={t('sendCode')} disabled={!me.identity.phone} loading={act.busy === 'send'} onPress={() => void send()} />}
      {sure ? <Confirm title={t('deleteAsk')} yes={t('deleteYes')} no={t('stay')} danger busy={act.busy === 'delete'} error={act.error ? err(act.error) : null} onYes={() => void remove()} onNo={() => setSure(false)}>{t('deleteAskSub')}</Confirm> : null}
    </Screen>
  )
}

const TONE = { OPEN: 'warn', DONE: 'good', REFUSED: 'bad', WITHDRAWN: 'plain' } as const
export function Requests() {
  const { me, t, err, lang } = useMe(), d = useData<Request[]>(core, '/patient/requests'), act = useAction(), [form, setForm] = useState(false)
  const back = (r: Request) => act.run(async () => { await post(`/patient/requests/${r.hospital.id}/${r.id}/withdraw`); await d.reload() }, r.id)
  return (
    <Screen onRefresh={d.reload} foot={me.hospitals.length ? <Button title={t('newRequest')} onPress={() => setForm(true)} /> : undefined}>
      <Muted>{t('requestsSub')}</Muted>
      {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'mail-outline', title: t('noRequests') }}>{(l) => (
        <>{l.map((r) => <Card key={r.id}><Row between style={{ alignItems: 'flex-start' }}><T bold style={{ flex: 1 }}>{t(`q${r.kind}`, { name: r.memberName ?? '' })}</T><Tag tone={TONE[r.status]} label={t(`s${r.status}`)} /></Row><Muted>{`${r.hospital.name} · ${longDate(r.createdAt, lang)}`}</Muted>{r.note ? <T size="small">{r.note}</T> : null}{r.answer ? <T bold>{t('answer', { text: r.answer })}</T> : null}{r.status === 'OPEN' ? <Button small kind="quiet" title={t('withdraw')} loading={act.busy === r.id} onPress={() => void back(r)} /> : null}</Card>)}</>
      )}</Show>
      {form ? <NewRequest onClose={() => setForm(false)} onDone={() => { setForm(false); void d.reload() }} /> : null}
    </Screen>
  )
}
const ASK = ['DATA_COPY', 'CORRECTION', 'CLOSE_ACCOUNT'] as const
function NewRequest({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { me, t, err } = useMe(), act = useAction(), [tid, setTid] = useState(me.hospitals[0]!.tenantId), [kind, setKind] = useState<(typeof ASK)[number] | null>(null), [note, setNote] = useState('')
  const send = () => act.run(async () => { await post(`/patient/requests/${tid}`, { kind, note: note.trim() || undefined }); onDone() })
  return (
    <Sheet title={t('newRequest')} closeLabel={t('close')} onClose={onClose}>
      {me.hospitals.length > 1 ? <Chips label={t('where')} value={tid} onChange={setTid} options={me.hospitals.map((h) => ({ value: h.tenantId, label: h.name }))} /> : null}
      <Chips value={kind} onChange={setKind} options={ASK.map((k) => ({ value: k, label: t(`q${k}`) }))} />
      {kind ? <>{kind === 'CLOSE_ACCOUNT' ? <Note tone="warn">{t('closeWarn')}</Note> : null}<Field label={t(kind === 'CORRECTION' ? 'noteCorrection' : 'noteAny')} multiline maxLength={1000} value={note} onChangeText={setNote} />{act.error ? <Note tone="bad">{err(act.error)}</Note> : null}<Button title={t('askHospital')} loading={!!act.busy} disabled={kind === 'CORRECTION' && note.trim().length < 5} onPress={() => void send()} /></> : null}
    </Sheet>
  )
}

export function Privacy() {
  const { t } = useMe(), nav = useGo()
  return <Screen>{([1, 2, 3, 4, 5] as const).map((n) => <Card key={n}><T bold role="header">{t(`p${n}t`)}</T><T>{t(`p${n}`)}</T></Card>)}<Button kind="ghost" title={t('requests')} onPress={() => nav.open({ at: 'requests' })} /><Button kind="ghost" title={t('phones')} onPress={() => nav.open({ at: 'phones' })} /></Screen>
}
