import { CameraView, useCameraPermissions } from 'expo-camera'
import { useEffect, useRef, useState } from 'react'
import { Image, Linking, Platform, ScrollView, View } from 'react-native'
import { ApiError, deletePhoto, pickFile, readPhoto, useAction, type Picked } from '@hms/mobile-core'
import { Button, Chips, Field, Muted, Note, Screen, T } from '@hms/ui-native'
import { plural, useGo, useGuard } from '../bits'
import { core } from '../core'
import { bestSize, MAX_BYTES } from '../photo'

const KINDS = [{ value: 'PRESCRIPTION_SCAN', label: 'Prescription' }, { value: 'LAB_REPORT', label: 'Lab report' }, { value: 'IMAGING', label: 'X-ray or scan' }, { value: 'DISCHARGE_SUMMARY', label: 'Discharge summary' }, { value: 'CONSENT', label: 'Consent' }, { value: 'ID_PROOF', label: 'ID proof' }, { value: 'INSURANCE', label: 'Insurance' }, { value: 'OTHER', label: 'Other' }]
interface Leaf { key: string; file: Picked; taken: boolean }
/** Papers a patient brings, page by page. Each page is sealed on the phone first and then sent, so a dead spot or a dead battery loses none of them. */
export default function Pages({ patientId, name, appointmentId }: { patientId: string; name: string; appointmentId?: string }) {
  const nav = useGo(), [perm, ask] = useCameraPermissions(), cam = useRef<CameraView>(null), act = useAction()
  const [size, setSize] = useState<string>(), [light, setLight] = useState(false), [leaves, setLeaves] = useState<Leaf[]>([]), [kind, setKind] = useState('PRESCRIPTION_SCAN'), [title, setTitle] = useState(''), [done, setDone] = useState<{ sent: number; waiting: number } | null>(null)
  const guard = useGuard(leaves.length > 0 && !act.busy)
  // The camera leaves pictures of papers in the clear until they are sealed: they go when this screen does, whatever happened.
  const mine = useRef<Leaf[]>([]); mine.current = leaves
  useEffect(() => () => { mine.current.filter((l) => l.taken).forEach((l) => deletePhoto(l.file.uri)) }, [])
  const add = (file: Picked, taken: boolean) => { if (file.size > MAX_BYTES) { if (taken) deletePhoto(file.uri); throw new ApiError(413, 'That file is larger than 10 MB. Take a photo of the paper instead.') } setDone(null); setLeaves((l) => [...l, { key: `${Date.now()}-${l.length}`, file, taken }]) }
  const shoot = () => act.run(async () => { const p = await cam.current?.takePictureAsync({ quality: 0.6, exif: false, skipProcessing: false }); if (p?.uri) add(readPhoto(p.uri), true) }, 'shoot')
  const choose = () => act.run(async () => { const f = await pickFile(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']); if (f) add(f, false) }, 'pick')
  const drop = (l: Leaf) => { if (l.taken) deletePhoto(l.file.uri); setLeaves((x) => x.filter((y) => y !== l)) }
  const save = () => act.run(async () => {
    const words = title.trim() || KINDS.find((k) => k.value === kind)!.label, all = leaves, count = { sent: 0, waiting: 0 }
    for (const [i, l] of all.entries()) {
      const label = all.length > 1 ? `${words}, page ${i + 1} of ${all.length}` : words
      const bytes = await l.file.bytes()
      if (bytes.length > MAX_BYTES) throw new ApiError(413, `Page ${i + 1} is larger than 10 MB. Take it again.`)
      const r = await core.submit({ kind: 'document', method: 'POST', path: `/patients/${patientId}/documents`, body: { kind, title: label, ...(appointmentId ? { appointmentId } : {}) }, title: label, who: name, file: { bytes, name: l.taken ? `page-${i + 1}.jpg` : l.file.name, type: l.file.type } })
      count[r.state]++
      drop(l)
    }
    setTitle(''); setDone(count)
  }, 'save')
  return (
    <Screen foot={leaves.length ? <Button title={`Add ${plural(leaves.length, 'page')} to the record`} loading={act.busy === 'save'} onPress={() => void save()} /> : undefined}>
      <T bold>{name}</T>
      {done ? <Note tone={done.waiting ? 'warn' : 'good'}>{done.waiting ? `${plural(done.waiting, 'page is', 'pages are')} kept on this phone and will go when there is a connection.${done.sent ? ` ${plural(done.sent, 'page is', 'pages are')} in the record already.` : ''}` : `${plural(done.sent, 'page is', 'pages are')} in the record.`}</Note> : null}
      {perm?.granted ? (
        <>
          <View accessible accessibilityLabel="Camera" style={{ height: 380, borderRadius: 20, overflow: 'hidden', backgroundColor: '#000' }}>
            <CameraView ref={cam} style={{ flex: 1 }} facing="back" enableTorch={light} pictureSize={size} onCameraReady={() => { if (Platform.OS !== 'web') void cam.current?.getAvailablePictureSizesAsync().then((s) => setSize(bestSize(s))).catch(() => undefined) }} />
          </View>
          <Muted>Lay the paper flat in good light and fill the picture with it.</Muted>
          <Button title={leaves.length ? `Take page ${leaves.length + 1}` : 'Take the picture'} kind={leaves.length ? 'ghost' : 'primary'} icon="camera" loading={act.busy === 'shoot'} onPress={() => void shoot()} />
          {Platform.OS !== 'web' ? <Button small kind="quiet" icon={light ? 'flash-off' : 'flash'} title={light ? 'Light off' : 'Light on'} onPress={() => setLight(!light)} /> : null}
        </>
      ) : perm && !perm.canAskAgain ? <Note tone="warn" action={Platform.OS === 'web' ? undefined : { label: 'Open the phone settings', onPress: () => void Linking.openSettings() }}>The camera is switched off for this app. You can still choose a photo or a PDF that is on the phone.</Note>
        : <Button title="Use the camera" icon="camera" onPress={() => void ask()} />}
      <Button small kind="quiet" icon="folder-open" title="Choose a photo or PDF instead" loading={act.busy === 'pick'} onPress={() => void choose()} />
      {leaves.length ? (
        <>
          <ScrollView horizontal contentContainerStyle={{ gap: 12 }}>{leaves.map((l, i) => (
            <View key={l.key} style={{ width: 116, gap: 4 }}>
              {l.file.type.startsWith('image/') ? <Image source={{ uri: l.file.uri }} accessibilityLabel={`Page ${i + 1}`} style={{ width: 116, height: 150, borderRadius: 10 }} /> : <View style={{ height: 150, justifyContent: 'center' }}><T center size="small">{l.file.name}</T></View>}
              <Button small kind="quiet" title="Remove" hint={`Removes page ${i + 1}`} onPress={() => drop(l)} />
            </View>
          ))}</ScrollView>
          <Chips label="What is it" value={kind} onChange={setKind} options={KINDS} />
          <Field label="Title (optional)" maxLength={90} placeholder="For example: discharge summary, City Hospital" value={title} onChangeText={setTitle} />
        </>
      ) : null}
      {act.error ? <Note tone="bad">{act.error.message}</Note> : null}
      <Button kind="quiet" title="Done" onPress={() => nav.back()} />
      {guard}
    </Screen>
  )
}
