import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRef, useState } from 'react'
import { Linking, Platform, View } from 'react-native'
import { Button, Field, Muted, Note } from '@hms/ui-native'

/** Reads one code with the camera, or typed by hand when a label is torn or the camera may not be used. The same code held in view counts once. */
export default function Reader({ hint, onCode, onClose, keep, typed = true }: { hint: string; onCode: (code: string) => void; onClose?: () => void; /** Stay open for the next one. */ keep?: boolean; typed?: boolean }) {
  const [perm, ask] = useCameraPermissions(), [text, setText] = useState(''), [light, setLight] = useState(false)
  const last = useRef({ code: '', at: 0 }), shut = useRef(false)
  const saw = (raw: string) => {
    const code = raw.trim(), now = Date.now()
    if (code.length < 2 || shut.current || (code === last.current.code && now - last.current.at < 4000)) return
    last.current = { code, at: now }
    if (!keep) shut.current = true
    onCode(code)
  }
  const enter = () => { const c = text.trim(); if (c.length >= 2) { setText(''); onCode(c) } }
  return (
    <View style={{ gap: 10 }}>
      {/* In a browser the reader would fetch its decoder from another company's server, so there the number is typed. */}
      {Platform.OS === 'web' ? <Muted>The camera reads codes in the phone app.</Muted> : perm?.granted ? (
        <>
          <View accessible accessibilityLabel={`Camera. ${hint}`} style={{ height: 280, borderRadius: 20, overflow: 'hidden', backgroundColor: '#000' }}>
            <CameraView style={{ flex: 1 }} enableTorch={light} barcodeScannerSettings={{ barcodeTypes: ['qr', 'code128', 'code39', 'ean13', 'ean8', 'upc_a'] }} onBarcodeScanned={({ data }) => saw(data)} />
          </View>
          <Muted>{hint}</Muted>
          <Button small kind="quiet" icon={light ? 'flash-off' : 'flash'} title={light ? 'Light off' : 'Light on'} onPress={() => setLight(!light)} />
        </>
      ) : perm && !perm.canAskAgain ? <Note tone="warn" action={{ label: 'Open the phone settings', onPress: () => void Linking.openSettings() }}>The camera is switched off for this app. Switch it on in the phone settings, or type the number under the barcode.</Note>
        : <Button kind="ghost" icon="camera" title="Use the camera" onPress={() => void ask()} />}
      {typed ? <><Field label="Or type the number" autoCapitalize="characters" autoCorrect={false} maxLength={200} value={text} onChangeText={setText} onSubmitEditing={enter} /><Button small kind="ghost" title="Look it up" disabled={text.trim().length < 2} onPress={enter} /></> : null}
      {onClose ? <Button small kind="quiet" title="Stop" onPress={onClose} /> : null}
    </View>
  )
}
