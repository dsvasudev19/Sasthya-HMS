import { sha256 } from '@noble/hashes/sha2'
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils'

/**
 * Random bytes on a phone. React Native has no crypto.getRandomValues, and the phone's own random UUIDs (UUID.randomUUID on Android, UUID() on iOS) carry
 * 122 unpredictable bits each. Four of them hashed together give every 32-byte block more than enough.
 */
export function randomFromUuids(n: number, uuid: () => string): Uint8Array {
  const blocks: Uint8Array[] = []
  for (let have = 0; have < n; have += 32) blocks.push(sha256(utf8ToBytes(`${uuid()}${uuid()}${uuid()}${uuid()}`)))
  return concatBytes(...blocks).slice(0, n)
}
