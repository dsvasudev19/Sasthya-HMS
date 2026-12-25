/** Choosing where and whom: cards with a picture. The hospital's own photo where it gave one, a drawing otherwise. */
import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { Image, Pressable, View } from 'react-native'
import { DoctorArt, HospitalArt } from './art'
import { drName, rupees, specialist } from './bits'
import { useMe } from './session'
import type { Doctor } from './types'
import { Muted, T, usePalette } from './ui'

/** A picture that falls back to the drawing when there is none, or it will not load. */
function Picture({ url, drawing }: { url?: string | null; drawing: React.ReactNode }) {
  const [broken, setBroken] = useState<string | null>(null)
  return url && broken !== url ? <Image source={{ uri: url }} onError={() => setBroken(url)} resizeMode="cover" style={{ width: '100%', height: '100%' }} accessibilityIgnoresInvertColors /> : <>{drawing}</>
}
const Tick = ({ on }: { on: boolean }) => {
  const p = usePalette()
  return <Ionicons name={on ? 'checkbox' : 'square-outline'} size={26} color={on ? p.brandText : p.edge} />
}

export function PlaceCard({ name, sub, address, url, selected, onPress }: { name: string; sub?: string | null; address?: string | null; url?: string | null; selected: boolean; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={[name, sub, address].filter(Boolean).join(', ')} accessibilityState={{ checked: selected }} onPress={onPress} className={`overflow-hidden rounded-3xl border-2 bg-card active:opacity-90 ${selected ? 'border-brand' : 'border-line/70'}`}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height: 118 }}><Picture url={url} drawing={<HospitalArt />} /></View>
      <View className="flex-row items-center gap-3 p-3.5">
        <View className="flex-1 gap-0.5">
          <T size="sub" bold>{name}</T>
          {sub ? <T size="small" bold color="brandText">{sub}</T> : null}
          {address ? <View className="flex-row items-start gap-1"><Ionicons name="location" size={14} color={p.muted} style={{ marginTop: 3 }} /><View className="flex-1"><Muted>{address}</Muted></View></View> : null}
        </View>
        <Tick on={selected} />
      </View>
    </Pressable>
  )
}

export function DoctorCard({ doctor: d, fee, selected, onPress }: { doctor: Doctor; fee: number | null; selected: boolean; onPress: () => void }) {
  const { t, lang } = useMe()
  const name = drName(d.name, lang) ?? t('anyDoctor'), role = specialist(d.specialty, t), price = fee ? rupees(fee) : t('feeAtDesk')
  return (
    <Pressable accessibilityRole="radio" accessibilityLabel={[name, role, d.qualification, price].filter(Boolean).join(', ')} accessibilityState={{ checked: selected }} onPress={onPress} className={`flex-row gap-3.5 rounded-3xl border-2 p-3 active:opacity-90 ${selected ? 'border-brand bg-brandSoft' : 'border-line/70 bg-card'}`}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="overflow-hidden rounded-2xl" style={{ width: 92, height: 112 }}><Picture url={d.photoUrl} drawing={<DoctorArt seed={d.id} />} /></View>
      <View className="flex-1 justify-between gap-1.5">
        <View className="gap-0.5">
          <View className="flex-row items-start gap-2"><View className="flex-1"><T size="sub" bold>{name}</T></View><Tick on={selected} /></View>
          {role ? <T size="small" bold color="brandText">{role}</T> : null}
          {d.qualification ? <Muted>{d.qualification}</Muted> : null}
        </View>
        <View className="flex-row flex-wrap items-baseline gap-x-1.5"><T size="head" bold>{price}</T>{fee ? <Muted>{t('perVisit')}</Muted> : null}</View>
      </View>
    </Pressable>
  )
}
