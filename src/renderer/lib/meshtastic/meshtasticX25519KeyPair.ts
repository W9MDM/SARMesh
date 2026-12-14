export interface MeshtasticX25519KeyPair {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
}

function base64UrlToBytes(value: string): Uint8Array {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Fresh Curve25519 DM keypair for a Meshtastic node, generated on this machine.
 *
 * Firmware cannot generate one from a Config write: a 32-byte private_key makes
 * it derive the public key from that key, and an all-zero key fails derivation
 * and leaves the node with a zero keypair. The official web client also
 * generates the pair client-side and sends both halves.
 *
 * The private scalar is clamped per RFC 7748. X25519 clamps on use anyway, so
 * the public key is the same either way; clamping just stores the canonical form.
 */
export async function generateMeshtasticX25519KeyPair(
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<MeshtasticX25519KeyPair> {
  const pair = await subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
  const jwk = await subtle.exportKey('jwk', pair.privateKey);
  if (typeof jwk.d !== 'string' || typeof jwk.x !== 'string') {
    throw new Error('X25519 key export did not include key material');
  }
  const privateKey = base64UrlToBytes(jwk.d);
  const publicKey = base64UrlToBytes(jwk.x);
  if (privateKey.length !== 32 || publicKey.length !== 32) {
    throw new Error('X25519 key export returned an unexpected key length');
  }
  privateKey[0] &= 0xf8;
  privateKey[31] = (privateKey[31] & 0x7f) | 0x40;
  return { publicKey, privateKey };
}
