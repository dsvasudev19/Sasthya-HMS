import type { ComponentType, ReactNode } from 'react'
import type { ViewProps } from 'react-native'
// Android draws apps behind the status and navigation bars. React Native has the view that makes room for them, but its public SafeAreaView is a plain
// View on Android, so the native one is used directly (react-native 0.86, ReactSafeAreaView.kt).
import Native from 'react-native/Libraries/Components/SafeAreaView/RCTSafeAreaViewNativeComponent'

const Area = Native as unknown as ComponentType<ViewProps>
export const SafeArea = ({ children, color }: { children: ReactNode; color: string }) => <Area style={{ flex: 1, backgroundColor: color }}>{children}</Area>
