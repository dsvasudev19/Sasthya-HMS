import { useState } from 'react'
import { View } from 'react-native'
import { ApiError, useAction, useData } from '@hms/mobile-core'
import { Avatar, Button, Card, Chips, Confirm, Field, IconBadge, LinkRow, Muted, Note, Result, Row, Screen, Sheet, T } from '../ui'
import { Show, useGo, useKey } from '../bits'
import { api, core, post } from '../core'
import { useMe } from '../session'
import type { Hospital, Listed, Member, Relation } from '../types'
import { PersonForm, personBody, personReady, YearForm, type NewPerson } from './Hospitals'

const REL: Exclude<Relation, 'SELF'>[] = ['SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER']
export default function Family() {
  const { me, t, err, refresh } = useMe(), nav = useGo(), act = useAction()
  const [add, setAdd] = useState<Hospital | null>(null), [drop, setDrop] = useState<{ h: Hospital; p: Member } | null>(null)
  const remove = () => act.run(async () => { await api(`/patient/family/${drop!.h.tenantId}/${drop!.p.id}`, { method: 'DELETE' }); setDrop(null); await refresh() })
  return (
    <Screen onRefresh={refresh}>
      <Muted>{t('familySub')}</Muted>
      {me.hospitals.map((h) => (
        <Card key={h.tenantId}>
          <Row className="!flex-nowrap"><IconBadge size="sm" icon="business" /><T size="sub" bold role="header" className="flex-1">{h.name}</T></Row>
          {h.people.map((p) => <Row key={p.id} between className="min-h-[56px] !flex-nowrap"><Avatar name={p.name} /><View className="flex-1"><T bold>{p.name}</T><Muted>{`${t(`r${p.relation}`)} · ${p.patientNo}`}</Muted></View>{p.relation !== 'SELF' ? <Button small kind="quiet" title={t('remove')} hint={p.name} onPress={() => { act.clear(); setDrop({ h, p }) }} /> : null}</Row>)}
          <Button small kind="ghost" icon="person-add" title={t('addPerson')} onPress={() => setAdd(h)} />
        </Card>
      ))}
      {!me.hospitals.length ? <Button title={t('chooseHospital')} onPress={() => nav.open({ at: 'hospitals' })} /> : null}
      {add ? <Add h={add} onClose={() => setAdd(null)} onRequests={() => { setAdd(null); nav.open({ at: 'requests' }) }} onAdded={() => void refresh()} /> : null}
      {drop ? <Confirm icon="person-remove" title={t('removeAsk', { name: drop.p.name })} yes={t('remove')} no={t('keepIt')} danger busy={!!act.busy} error={act.error ? err(act.error) : null} onYes={() => void remove()} onNo={() => setDrop(null)}>{t('removeSub')}</Confirm> : null}
    </Screen>
  )
}

/** Three ways in: someone the hospital already has under this number, someone new to it, or someone with a number of their own, whom the hospital must ask. */
function Add({ h, onClose, onAdded, onRequests }: { h: Hospital; onClose: () => void; onAdded: () => void; onRequests: () => void }) {
  const { t, err } = useMe(), act = useAction(), key = useKey()
  const under = useData<Listed[]>(core, `/patient/hospitals/${h.tenantId}/people`, { save: false })
  const [rel, setRel] = useState<(typeof REL)[number] | null>(null), [way, setWay] = useState<'known' | 'new' | 'other' | null>(null), [year, setYear] = useState<Listed | null>(null), [p, setP] = useState<NewPerson>({ fullName: '', gender: null, year: '' }), [no, setNo] = useState('')
  // How it went is shown in this same sheet: closing one pop-up while opening another can leave an iPhone deaf to every tap.
  const [said, setSaid] = useState<{ words: string; asked: boolean } | null>(null)
  const onDone = (words: string, asked = false) => { setSaid({ words, asked }); onAdded() }
  const list = under.data ?? [], shown = way ?? (list.length ? 'known' : 'new')
  const save = (body: object) => act.run(async () => {
    try { const r = await post<{ name: string }>(`/patient/family/${h.tenantId}`, { relation: rel, ...body }, key.get()); key.renew(); onDone(t('added', { name: r.name })) } catch (e) {
      const x = e as ApiError
      key.renew()
      if (x.code === 'CONFIRM_YEAR') return setYear((x.body?.['people'] as Listed[])[0] ?? null)
      if (x.code === 'CHOOSE_PERSON') { await under.reload(); setWay('known') }
      if (x.code === 'ALREADY') throw new ApiError(409, t('already'))
      throw e
    }
  })
  const ask = () => act.run(async () => { await post(`/patient/family/${h.tenantId}/request`, { relation: rel, fullName: p.fullName.trim(), patientNo: no.trim() || undefined }); onDone(t('asked'), true) })
  if (said) return <Sheet title={t('family')} closeLabel={t('close')} onClose={onClose}><Result mood={said.asked ? 'info' : 'good'} icon={said.asked ? 'paper-plane' : 'checkmark'} title={said.words}>{said.asked ? <Button kind="ghost" title={t('requests')} onPress={onRequests} /> : null}<Button title={t('done')} onPress={onClose} /></Result></Sheet>
  if (year) return <Sheet title={t('yearTitle')} closeLabel={t('close')} onClose={onClose}><YearForm name={year.name} busy={!!act.busy} error={act.error} onSend={(confirmYear) => void save({ patientId: year.patientId, confirmYear })} /></Sheet>
  return (
    <Sheet icon="person-add" title={t('addPerson')} closeLabel={t('close')} onClose={onClose}>
      <Chips label={t('relation')} value={rel} onChange={setRel} options={REL.map((r) => ({ value: r, label: t(`r${r}`) }))} />
      {rel ? (
        <>
          <Chips value={shown} onChange={(w) => { act.clear(); setWay(w) }} options={[...(list.length ? [{ value: 'known' as const, label: t('underNumber', { hospital: h.name }) }] : []), { value: 'new', label: t('newPerson') }, { value: 'other', label: t('otherNumberPerson') }]} />
          {shown === 'known' ? <Show d={under}>{(l) => <>{l.map((x) => <LinkRow key={x.patientId} lead={<Avatar name={x.name} />} title={x.name} onPress={() => (x.askYear ? (act.clear(), setYear(x)) : void save({ patientId: x.patientId }))} />)}</>}</Show> : null}
          {shown === 'new' ? <PersonForm value={p} onChange={setP} /> : null}
          {shown === 'other' ? <><Muted>{t('otherNumberSub')}</Muted><Field label={t('fullName')} maxLength={120} value={p.fullName} onChangeText={(fullName) => setP({ ...p, fullName })} /><Field label={t('theirNo')} autoCapitalize="characters" maxLength={30} value={no} onChangeText={setNo} /></> : null}
          {act.error ? <Note tone="bad">{err(act.error)}</Note> : null}
          {shown === 'new' ? <Button title={t('register')} loading={!!act.busy} disabled={!personReady(p, core.client.now())} onPress={() => void save(personBody(p))} /> : shown === 'other' ? <Button title={t('askHospital')} loading={!!act.busy} disabled={p.fullName.trim().length < 2} onPress={() => void ask()} /> : null}
        </>
      ) : null}
    </Sheet>
  )
}
