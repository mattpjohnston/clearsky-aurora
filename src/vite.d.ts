/// <reference types="vite/client" />
// workerd typegen emits `$public` for the C++ reserved word; runtime Web Crypto ECDH expects `public`.
interface SubtleCryptoDeriveKeyAlgorithm {
  public?: CryptoKey;
}
