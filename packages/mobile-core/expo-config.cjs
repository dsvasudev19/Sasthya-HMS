const { withAndroidManifest } = require('expo/config-plugins')

/**
 * What both apps share when they are built, on top of their own app.json. Set per build in eas.json or in the shell, never in the code:
 *   EXPO_PUBLIC_API_URL         the hospital server, https in every build that leaves a developer's desk
 *   EXPO_PUBLIC_EAS_PROJECT_ID  the project at expo.dev, needed for notifications; without it they are simply off
 *   APP_LINK_HOST               optional: the web app's own host, so that its links open the app (the host must also serve the two association files)
 */
module.exports = ({ config }, links = []) => {
  const profile = process.env.EAS_BUILD_PROFILE, url = process.env.EXPO_PUBLIC_API_URL ?? '', host = process.env.APP_LINK_HOST, projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID
  // Better no build than one that talks to nobody, or that sends patient data in the clear.
  if ((profile === 'preview' || profile === 'production') && !/^https:\/\/[^/]+/.test(url)) throw new Error('Set EXPO_PUBLIC_API_URL to the https address of the server before building')
  if (host && !/^[a-z0-9.-]+$/.test(host)) throw new Error('APP_LINK_HOST is a host name only, for example hms.example.org')
  const out = {
    ...config,
    extra: { ...config.extra, ...(projectId ? { eas: { projectId } } : {}) },
    ...(host && links.length ? {
      ios: { ...config.ios, associatedDomains: [`applinks:${host}`] },
      android: { ...config.android, intentFilters: [{ action: 'VIEW', autoVerify: true, category: ['BROWSABLE', 'DEFAULT'], data: links.map((pathPrefix) => ({ scheme: 'https', host, pathPrefix })) }] },
    } : {}),
  }
  // Android 9 and later refuse unencrypted traffic by themselves; this says so for the older ones too. Debug builds have their own manifest and may reach a laptop.
  return withAndroidManifest(out, (c) => { c.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'false'; return c })
}
