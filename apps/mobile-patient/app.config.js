const shared = require('../../packages/mobile-core/expo-config.cjs')

// Google sign-in needs a development or store build. On iOS the plugin also needs the reversed client id as a URL scheme.
const ios = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID
module.exports = (context) => {
  const config = shared(context, [])
  return ios ? { ...config, plugins: [...config.plugins, ['@react-native-google-signin/google-signin', { iosUrlScheme: `com.googleusercontent.apps.${ios.replace('.apps.googleusercontent.com', '')}` }]] } : config
}
