import { useEffect, useState } from 'react'
import { longDate, stamp, useAction, useData, useWaiting, type Core } from '@hms/mobile-core'
import Ionicons from '@expo/vector-icons/Ionicons'
import { Pressable, View } from 'react-native'
import { Avatar, Button, Card, Chips, Choice, CodeInput, Confirm, Divider, Field, Gradient, Group, Heading, IconBadge, Item, Muted, Note, Result, Row, Screen, Segmented, Sheet, T, Tag, Toggle, type Icon, type Tone } from '../ui'
import { LANGS } from '../strings'
import { Show, useGo } from '../bits'
import { api, core, post } from '../core'
import { googleIdToken, googleOn } from '../google'
import { useMe } from '../session'
import type { Phone, Request } from '../types'

export default function Me({ lock }: { lock: { state: { on: boolean; possible: boolean } | null; change: (on: boolean) => Promise<void> } }) {
  const { me, t, err, lang, setLang, theme, setTheme, refresh, signOut } = useMe(), nav = useGo(), act = useAction(), { entries } = useWaiting(core)
  const [leaving, setLeaving] = useState(false), [push, setPush] = useState<Awaited<ReturnType<Core['push']['status']>> | null>(null)
  useEffect(() => { void core.push.status().then(setPush) }, [])
  const remind = (on: boolean) => act.run(async () => { await api('/patient/preferences', { method: 'PATCH', body: JSON.stringify({ reminderOptOut: !on }) }); await refresh() }, 'remind')
  const google = () => act.run(async () => {
    if (me.google) await api('/patient/google', { method: 'DELETE' })
    else { const idToken = await googleIdToken(); if (!idToken) return; await api('/patient/google', { method: 'PUT', body: JSON.stringify({ idToken }) }) }
    await refresh()
  }, 'google')
  const name = me.identity.name ?? me.hospitals[0]?.people[0]?.name ?? me.identity.phone ?? '?'
  const tile = (icon: Icon, tone: Tone, label: string, onPress: () => void) => (
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} className="w-1/4 items-center gap-1.5 py-1 active:opacity-60"><IconBadge icon={icon} tone={tone} /><T size="tiny" bold center numberOfLines={2}>{label}</T></Pressable>
  )
  return (
    <Screen onRefresh={refresh}>
      <Gradient className="overflow-hidden rounded-3xl">
        <View className="items-center gap-2 px-5 pb-5 pt-6">
          <Avatar light size="lg" name={name} />
          <T size="head" bold center color="white">{name}</T>
          {me.identity.phone ? <T size="small" color="faint">{`+91 ${me.identity.phone}`}</T> : null}
        </View>
        {me.hospitals.map((h) => <View key={h.tenantId} className="flex-row items-center gap-3 border-t border-white/15 px-5 py-3"><Ionicons name="business" size={18} color="#ffffff" /><View className="flex-1"><T size="small" bold color="white">{h.name}</T><T size="tiny" color="faint">{t('patientNoIs', { no: h.patientNo })}</T></View></View>)}
      </Gradient>
      <Card>
        <View className="flex-row">
          {tile('people', 'brand', t('family'), () => nav.open({ at: 'family' }))}
          {tile('card', 'info', t('cards'), () => nav.open({ at: 'cards' }))}
          {tile('bed', 'bad', t('stays'), () => nav.open({ at: 'stays' }))}
          {tile('business', 'plain', t('hospitals'), () => nav.open({ at: 'hospitals' }))}
        </View>
      </Card>
      <Heading>{t('preferences')}</Heading>
      <Card className="!gap-3">
        <Row className="!flex-nowrap"><IconBadge size="sm" tone="info" icon="language" /><T bold className="flex-1">{t('language')}</T></Row>
        <Segmented value={lang} onChange={setLang} options={LANGS} />
        <Divider />
        <Row className="!flex-nowrap"><IconBadge size="sm" tone="warn" icon="contrast" /><T bold className="flex-1">{t('appearance')}</T></Row>
        <Segmented value={theme} onChange={setTheme} options={[{ value: 'system', label: t('themeSystem'), icon: 'phone-portrait' }, { value: 'light', label: t('themeLight'), icon: 'sunny' }, { value: 'dark', label: t('themeDark'), icon: 'moon' }]} />
        {me.hospitals.length ? <><Divider /><Toggle icon="notifications" label={t('reminders')} sub={t('remindersSub')} value={!me.reminderOptOut} disabled={!!act.busy} onChange={(v) => void remind(v)} />{act.error && act.busy !== 'google' ? <Note tone="bad">{err(act.error)}</Note> : null}{me.notifications === false ? null : push === 'off' ? <Muted>{t('pushOff')}</Muted> : push === 'not-asked' ? <Button small kind="ghost" icon="notifications-outline" title={t('pushOn')} onPress={() => void core.push.register(true).then(async () => setPush(await core.push.status()))} /> : null}</> : null}
      </Card>
      <Heading>{t('safety')}</Heading>
      <Card className="!gap-3">
        <Toggle icon="finger-print" label={t('lock')} sub={t(lock.state?.possible ? 'lockSub' : 'lockNone')} value={!!lock.state?.on} disabled={!lock.state?.possible} onChange={(v) => void lock.change(v)} />
        {googleOn ? <><Divider /><Row className="!flex-nowrap"><IconBadge size="sm" icon="logo-google" /><View className="flex-1"><T bold>{t('googleTitle')}</T><Muted>{t(me.google ? 'googleOnSub' : 'googleOffSub')}</Muted></View></Row><Button small kind="ghost" title={t(me.google ? 'googleRemove' : 'googleConnect')} loading={act.busy === 'google'} onPress={() => void google()} /></> : null}
      </Card>
      <Group>
        <Item icon="phone-portrait" title={t('phones')} sub={t('phonesSub')} onPress={() => nav.open({ at: 'phones' })} />
        <Item icon="shield-checkmark" title={t('privacy')} onPress={() => nav.open({ at: 'privacy' })} />
        <Item icon="mail" title={t('requests')} onPress={() => nav.open({ at: 'requests' })} />
      </Group>
      <Button kind="ghost" icon="log-out" title={t('signOut')} onPress={() => setLeaving(true)} />
      <Group><Item tone="bad" icon="trash" title={t('deleteAccount')} sub={t('deleteAccountSub')} onPress={() => nav.open({ at: 'deleteAccount' })} /></Group>
      {leaving ? <Confirm icon="log-out" title={t('signOutAsk')} yes={t('signOut')} no={t('stay')} danger={entries.length > 0} busy={act.busy === 'out'} onYes={() => void act.run(signOut, 'out')} onNo={() => setLeaving(false)}>{entries.length ? t('signOutFiles', { n: entries.length }) : t('signOutSub')}</Confirm> : null}
    </Screen>
  )
}

export function Phones() {
  const { t, err, lang } = useMe(), d = useData<Phone[]>(core, '/patient/sessions', { save: false }), act = useAction(), [end, setEnd] = useState<Phone | null>(null)
  const go = () => act.run(async () => { await api(`/patient/sessions/${end!.id}`, { method: 'DELETE' }); setEnd(null); await d.reload() })
  return (
    <Screen onRefresh={d.reload}>
      <Show d={d}>{(l) => <>{l.map((p) => <Card key={p.id}><Row className="!flex-nowrap"><IconBadge icon="phone-portrait" tone={p.current ? 'good' : 'plain'} /><View className="flex-1"><T bold>{p.device ?? t('aPhone')}</T><Muted>{t('phoneTimes', { since: longDate(p.signedInAt, lang), used: stamp(p.lastUsedAt, core.client.now(), lang) })}</Muted></View></Row>{p.current ? <Tag tone="good" label={t('thisPhone')} /> : null}{!p.current ? <Button small kind="danger" title={t('endIt')} onPress={() => { act.clear(); setEnd(p) }} /> : null}</Card>)}</>}</Show>
      {end ? <Confirm icon="phone-portrait" title={t('endAsk', { device: end.device ?? t('aPhone') })} yes={t('endIt')} no={t('cancel')} danger busy={!!act.busy} error={act.error ? err(act.error) : null} onYes={() => void go()} onNo={() => setEnd(null)} /> : null}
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
  if (gone) return <Screen foot={<Button title={t('close')} onPress={() => void accountDeleted()} />}><Result title={t('accountGone')} />{gone.keptForWork ? <Note tone="info">{t('keptForWork')}</Note> : null}{where.length ? <Card><T bold>{t('hospitalKeeps')}</T><T>{t('hospitalKeepsSub')}</T>{where}</Card> : null}</Screen>
  return (
    <Screen>
      <Card tone="bad"><Row className="!flex-nowrap"><IconBadge size="sm" tone="bad" icon="trash" /><T bold className="flex-1">{t('whatGoes')}</T></Row><T>{t('whatGoesSub')}</T></Card>
      <Card><Row className="!flex-nowrap"><IconBadge size="sm" tone="info" icon="business" /><T bold className="flex-1">{t('hospitalKeeps')}</T></Row><T>{t('hospitalKeepsSub')}</T>{where}{me.hospitals.length ? <Button small kind="ghost" title={t('requests')} onPress={() => nav.open({ at: 'requests' })} /> : null}</Card>
      {sent ? <><Muted>{t('codeSent', { phone: me.identity.phone ?? '' })}</Muted><CodeInput label={t('code')} value={code} onChange={(x) => { act.clear(); setCode(x.replace(/\D/g, '')) }} />{__DEV__ && dev ? <Muted>{dev}</Muted> : null}</> : <Muted>{t('deleteCodeWhy')}</Muted>}
      {act.error && !sure ? <Note tone="bad">{err(act.error)}</Note> : null}
      {sent ? <><Button kind="danger" title={t('deleteAccount')} disabled={code.length !== 6} onPress={() => { act.clear(); setSure(true) }} /><Button kind="quiet" title={t('codeAgain')} loading={act.busy === 'send'} onPress={() => void send()} /></> : <Button title={t('sendCode')} disabled={!me.identity.phone} loading={act.busy === 'send'} onPress={() => void send()} />}
      {sure ? <Confirm icon="trash" title={t('deleteAsk')} yes={t('deleteYes')} no={t('stay')} danger busy={act.busy === 'delete'} error={act.error ? err(act.error) : null} onYes={() => void remove()} onNo={() => setSure(false)}>{t('deleteAskSub')}</Confirm> : null}
    </Screen>
  )
}

const KIND: Record<Request['kind'], Icon> = { FAMILY_LINK: 'people', DATA_COPY: 'copy', CORRECTION: 'create', CLOSE_ACCOUNT: 'close-circle' }
const TONE = { OPEN: 'warn', DONE: 'good', REFUSED: 'bad', WITHDRAWN: 'plain' } as const
export function Requests() {
  const { me, t, err, lang } = useMe(), d = useData<Request[]>(core, '/patient/requests'), act = useAction(), [form, setForm] = useState(false)
  const back = (r: Request) => act.run(async () => { await post(`/patient/requests/${r.hospital.id}/${r.id}/withdraw`); await d.reload() }, r.id)
  return (
    <Screen onRefresh={d.reload} foot={me.hospitals.length ? <Button title={t('newRequest')} onPress={() => setForm(true)} /> : undefined}>
      <Muted>{t('requestsSub')}</Muted>
      {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
      <Show d={d} isEmpty={(l) => !l.length} empty={{ icon: 'mail-outline', title: t('noRequests') }}>{(l) => (
        <>{l.map((r) => <Card key={r.id}><Row className="!flex-nowrap"><IconBadge icon={KIND[r.kind]} /><View className="flex-1"><T bold>{t(`q${r.kind}`, { name: r.memberName ?? '' })}</T><Muted>{`${r.hospital.name} · ${longDate(r.createdAt, lang)}`}</Muted></View></Row><Tag tone={TONE[r.status]} label={t(`s${r.status}`)} />{r.note ? <T size="small">{r.note}</T> : null}{r.answer ? <T bold>{t('answer', { text: r.answer })}</T> : null}{r.status === 'OPEN' ? <Button small kind="quiet" title={t('withdraw')} loading={act.busy === r.id} onPress={() => void back(r)} /> : null}</Card>)}</>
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
    <Sheet icon="mail" title={t('newRequest')} closeLabel={t('close')} onClose={onClose}>
      {me.hospitals.length > 1 ? <Chips label={t('where')} value={tid} onChange={setTid} options={me.hospitals.map((h) => ({ value: h.tenantId, label: h.name }))} /> : null}
      <View accessibilityRole="radiogroup" className="gap-2.5">{ASK.map((k) => <Choice key={k} lead={<IconBadge size="sm" icon={KIND[k]} />} title={t(`q${k}`)} selected={kind === k} onPress={() => setKind(k)} />)}</View>
      {kind ? <>{kind === 'CLOSE_ACCOUNT' ? <Note tone="warn">{t('closeWarn')}</Note> : null}<Field label={t(kind === 'CORRECTION' ? 'noteCorrection' : 'noteAny')} multiline maxLength={1000} value={note} onChangeText={setNote} />{act.error ? <Note tone="bad">{err(act.error)}</Note> : null}<Button title={t('askHospital')} loading={!!act.busy} disabled={kind === 'CORRECTION' && note.trim().length < 5} onPress={() => void send()} /></> : null}
    </Sheet>
  )
}

export function Privacy() {
  const { t } = useMe(), nav = useGo()
  const icons: Icon[] = ['phone-portrait', 'business', 'eye', 'eye-off', 'shield-checkmark']
  return <Screen>{([1, 2, 3, 4, 5] as const).map((n) => <Card key={n}><Row className="!flex-nowrap"><IconBadge size="sm" icon={icons[n - 1]!} /><T bold role="header" className="flex-1">{t(`p${n}t`)}</T></Row><T color="muted">{t(`p${n}`)}</T></Card>)}<Button kind="ghost" title={t('requests')} onPress={() => nav.open({ at: 'requests' })} /><Button kind="ghost" title={t('phones')} onPress={() => nav.open({ at: 'phones' })} /></Screen>
}
