import type { ReactNode } from 'react'
import { SafeAreaView } from 'react-native'

/** Keeps the app clear of the notch and the home bar. */
export const SafeArea = ({ children, color }: { children: ReactNode; color: string }) => <SafeAreaView style={{ flex: 1, backgroundColor: color }}>{children}</SafeAreaView>
