const shared = require('../../packages/mobile-core/expo-config.cjs')

// An invitation link from the hospital's message opens the app when APP_LINK_HOST is set.
module.exports = (context) => shared(context, ['/join'])
