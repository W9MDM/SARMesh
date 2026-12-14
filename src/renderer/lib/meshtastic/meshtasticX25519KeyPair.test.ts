import { createPrivateKey, createPublicKey } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { generateMeshtasticX25519KeyPair } from './meshtasticX25519KeyPair';

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

describe('generateMeshtasticX25519KeyPair', () => {
  it('returns 32-byte keys that are not all zero', async () => {
    const { publicKey, privateKey } = await generateMeshtasticX25519KeyPair();
    expect(publicKey).toHaveLength(32);
    expect(privateKey).toHaveLength(32);
    expect(privateKey.some((b) => b !== 0)).toBe(true);
    expect(publicKey.some((b) => b !== 0)).toBe(true);
  });

  it('clamps the private scalar per RFC 7748', async () => {
    const { privateKey } = await generateMeshtasticX25519KeyPair();
    expect(privateKey[0] & 0x07).toBe(0);
    expect(privateKey[31] & 0x80).toBe(0);
    expect(privateKey[31] & 0x40).toBe(0x40);
  });

  it('public key is the X25519 public key of the private key', async () => {
    const { publicKey, privateKey } = await generateMeshtasticX25519KeyPair();
    const priv = createPrivateKey({
      key: { kty: 'OKP', crv: 'X25519', d: toBase64Url(privateKey), x: toBase64Url(publicKey) },
      format: 'jwk',
    });
    const derived = createPublicKey(priv).export({ format: 'jwk' });
    expect(derived.x).toBe(toBase64Url(publicKey));
  });

  it('generates a different pair each time', async () => {
    const a = await generateMeshtasticX25519KeyPair();
    const b = await generateMeshtasticX25519KeyPair();
    expect(toBase64Url(a.privateKey)).not.toBe(toBase64Url(b.privateKey));
  });

  it('rejects an export without key material', async () => {
    const subtle = {
      generateKey: () => Promise.resolve({ privateKey: {}, publicKey: {} }),
      exportKey: () => Promise.resolve({ kty: 'OKP' }),
    } as unknown as SubtleCrypto;
    await expect(generateMeshtasticX25519KeyPair(subtle)).rejects.toThrow(/key material/);
  });
});
