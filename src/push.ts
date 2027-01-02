import { isAllowedPushEndpoint, maskPushEndpoint } from "./web/destination.js";

export { isAllowedPushEndpoint, maskPushEndpoint };

export const DEFAULT_VAPID_SUBJECT = "https://clearsky-aurora.matthewjohnston89.workers.dev";

export type PushSubscriptionData = {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
};

type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

export type ResolvedVapid = {
  config: VapidConfig;
  signingKey: CryptoKey;
};

export type PushPayload = {
  title: string;
  body: string;
  tag?: string;
  url?: string;
};

export type PushSendOptions = {
  allowedOrigins?: readonly string[] | undefined;
  fetcher?: typeof fetch | undefined;
  now?: number | undefined;
  ttl?: number | undefined;
};

export type PushSendResult = {
  ok: boolean;
  status: number;
  gone: boolean;
  retryable: boolean;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const webPushInfoPrefix = encoder.encode("WebPush: info\0");
const cekInfo = encoder.encode("Content-Encoding: aes128gcm\0");
const nonceInfo = encoder.encode("Content-Encoding: nonce\0");
const recordSize = 4096;
const maxPlaintextBytes = 3900;

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function decodeBase64Url(input: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof input !== "string" || input.length === 0 || !/^[A-Za-z0-9_-]+={0,2}$/.test(input)) return null;
  const unpadded = input.replace(/=+$/, "");
  if (unpadded.length % 4 === 1) return null;
  const padded = unpadded.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (unpadded.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function validatePushSubscriptionSync(input: unknown, allowedOrigins?: readonly string[]): PushSubscriptionData | null {
  if (!isPlainRecord(input)) return null;
  const endpoint = input["endpoint"];
  const keys = input["keys"];
  if (!isPlainRecord(keys)) return null;
  const url = isAllowedPushEndpoint(endpoint, allowedOrigins);
  if (!url) return null;
  const p256dh = decodeBase64Url(keys["p256dh"]);
  const auth = decodeBase64Url(keys["auth"]);
  if (!p256dh || p256dh.byteLength !== 65 || p256dh[0] !== 0x04) return null;
  if (!auth || auth.byteLength !== 16) return null;
  return {
    endpoint: url.href,
    keys: {
      p256dh: encodeBase64Url(p256dh),
      auth: encodeBase64Url(auth),
    },
  };
}

export async function validatePushSubscription(
  input: unknown,
  allowedOrigins?: readonly string[],
): Promise<PushSubscriptionData | null> {
  const sub = validatePushSubscriptionSync(input, allowedOrigins);
  if (!sub) return null;
  const rawPub = decodeBase64Url(sub.keys.p256dh);
  if (!rawPub) return null;
  try {
    await crypto.subtle.importKey("raw", rawPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
    return sub;
  } catch {
    return null;
  }
}

function parseVapidSubject(input: string | undefined): string | null {
  const value = (input ?? "").trim() || DEFAULT_VAPID_SUBJECT;
  if (value.startsWith("mailto:")) return value.length > 7 && value.includes("@") ? value : null;
  const url = URL.parse(value);
  return url && url.protocol === "https:" && !url.username && !url.password ? value : null;
}

async function importJwkPrivateKey(rawJson: string, publicKeyBytes: Uint8Array): Promise<CryptoKey | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  if (parsed["kty"] !== "EC" || parsed["crv"] !== "P-256" || typeof parsed["d"] !== "string") return null;
  const expectedX = encodeBase64Url(publicKeyBytes.subarray(1, 33));
  const expectedY = encodeBase64Url(publicKeyBytes.subarray(33, 65));
  if (typeof parsed["x"] === "string" && parsed["x"] !== expectedX) return null;
  if (typeof parsed["y"] === "string" && parsed["y"] !== expectedY) return null;
  try {
    return await crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: expectedX,
        y: expectedY,
        d: parsed["d"],
        ext: false,
      },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  } catch {
    return null;
  }
}

async function importVapidPrivateKey(rawPrivateKey: string, publicKeyBytes: Uint8Array): Promise<CryptoKey | null> {
  const trimmed = rawPrivateKey.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) return importJwkPrivateKey(trimmed, publicKeyBytes);
  const bytes = decodeBase64Url(trimmed);
  if (!bytes) return null;
  // Check raw 32-byte P-256 scalar before JSON detection because a valid scalar may start with 0x7b ('{').
  if (bytes.byteLength === 32) {
    return crypto.subtle
      .importKey(
        "jwk",
        {
          kty: "EC",
          crv: "P-256",
          x: encodeBase64Url(publicKeyBytes.subarray(1, 33)),
          y: encodeBase64Url(publicKeyBytes.subarray(33, 65)),
          d: encodeBase64Url(bytes),
          ext: false,
        },
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"],
      )
      .catch(() => null);
  }
  if (bytes[0] === 0x7b) {
    // Base64url-encoded JWK JSON ("{...}")
    const jwkKey = await importJwkPrivateKey(decoder.decode(bytes), publicKeyBytes);
    if (jwkKey) return jwkKey;
  }
  return crypto.subtle
    .importKey("pkcs8", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
    .catch(() => null);
}

export async function resolveVapidConfig(env: {
  VAPID_PUBLIC_KEY?: string | undefined;
  VAPID_PRIVATE_KEY?: string | undefined;
  VAPID_SUBJECT?: string | undefined;
}): Promise<ResolvedVapid | null> {
  const publicKeyRaw = env.VAPID_PUBLIC_KEY?.trim();
  const privateKeyRaw = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKeyRaw || !privateKeyRaw) return null;
  const subject = parseVapidSubject(env.VAPID_SUBJECT);
  if (!subject) return null;
  const publicKeyBytes = decodeBase64Url(publicKeyRaw);
  if (!publicKeyBytes || publicKeyBytes.byteLength !== 65 || publicKeyBytes[0] !== 0x04) return null;
  let verifyKey: CryptoKey;
  try {
    verifyKey = await crypto.subtle.importKey("raw", publicKeyBytes, { name: "ECDSA", namedCurve: "P-256" }, false, [
      "verify",
    ]);
  } catch {
    return null;
  }
  const signingKey = await importVapidPrivateKey(privateKeyRaw, publicKeyBytes);
  if (!signingKey) return null;
  try {
    const probe = new Uint8Array([0x43, 0x53]);
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, probe);
    const matched = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifyKey, signature, probe);
    if (!matched) return null;
  } catch {
    return null;
  }
  return {
    config: {
      publicKey: encodeBase64Url(publicKeyBytes),
      privateKey: privateKeyRaw,
      subject,
    },
    signingKey,
  };
}

export async function encryptWebPush(
  payload: PushPayload,
  subscription: PushSubscriptionData,
): Promise<Uint8Array<ArrayBuffer>> {
  const plaintext = encoder.encode(JSON.stringify(payload));
  if (plaintext.byteLength > maxPlaintextBytes) throw new RangeError("Push payload exceeds size limit");
  const clientPublicKeyBytes = decodeBase64Url(subscription.keys.p256dh);
  const authSecretBytes = decodeBase64Url(subscription.keys.auth);
  if (!clientPublicKeyBytes || clientPublicKeyBytes.byteLength !== 65 || clientPublicKeyBytes[0] !== 0x04)
    throw new Error("Invalid push public key");
  if (!authSecretBytes || authSecretBytes.byteLength !== 16) throw new Error("Invalid push auth secret");

  const clientPublicKey = await crypto.subtle.importKey(
    "raw",
    clientPublicKeyBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const exportedServerKey = await crypto.subtle.exportKey("raw", ephemeral.publicKey);
  if (!(exportedServerKey instanceof ArrayBuffer)) throw new Error("Unexpected exported key format");
  const serverPublicKeyBytes = new Uint8Array(exportedServerKey);
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: clientPublicKey }, ephemeral.privateKey, 256),
  );
  const salt = crypto.getRandomValues(new Uint8Array(16));

  // RFC 8291 Stage 1: PRK_key = HKDF-Extract(auth_secret, ecdh_secret), IKM = HKDF-Expand(PRK_key, key_info, 32)
  const ecdhKey = await crypto.subtle.importKey("raw", ecdhSecret, "HKDF", false, ["deriveBits"]);
  const keyInfo = concatBytes(webPushInfoPrefix, clientPublicKeyBytes, serverPublicKeyBytes);
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: authSecretBytes, info: keyInfo },
      ecdhKey,
      256,
    ),
  );

  // RFC 8291 Stage 2: PRK = HKDF-Extract(salt, IKM), CEK (16B) & NONCE (12B)
  const ikmKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const [cekBits, nonceBits] = await Promise.all([
    crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: cekInfo }, ikmKey, 128),
    crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: nonceInfo }, ikmKey, 96),
  ]);

  const aesKey = await crypto.subtle.importKey("raw", cekBits, "AES-GCM", false, ["encrypt"]);
  const recordPlaintext = concatBytes(plaintext, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonceBits, tagLength: 128 }, aesKey, recordPlaintext),
  );

  // RFC 8188 aes128gcm header: salt (16) || rs (4 BE) || idlen (1 = 65) || server_pub (65)
  const header = new Uint8Array(86);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize, false);
  header[20] = 65;
  header.set(serverPublicKeyBytes, 21);
  return concatBytes(header, ciphertext);
}

export async function createVapidJwt(
  audience: string,
  subject: string,
  signingKey: CryptoKey,
  nowMs = Date.now(),
): Promise<string> {
  const header = encodeBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const exp = Math.floor(nowMs / 1000) + 43200;
  const claims = encodeBase64Url(encoder.encode(JSON.stringify({ aud: audience, exp, sub: subject })));
  const signingInput = `${header}.${claims}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, encoder.encode(signingInput)),
  );
  if (signature.byteLength !== 64) throw new Error("Unexpected VAPID signature length");
  return `${signingInput}.${encodeBase64Url(signature)}`;
}

export async function sendWebPush(
  subscription: PushSubscriptionData,
  payload: PushPayload,
  vapid: ResolvedVapid,
  options: PushSendOptions = {},
): Promise<PushSendResult> {
  const endpointUrl = isAllowedPushEndpoint(subscription.endpoint, options.allowedOrigins);
  if (!endpointUrl) return { ok: false, status: 400, gone: false, retryable: false };
  const body = await encryptWebPush(payload, subscription);
  const jwt = await createVapidJwt(
    endpointUrl.origin,
    vapid.config.subject,
    vapid.signingKey,
    options.now ?? Date.now(),
  );
  const transport = options.fetcher ?? fetch;
  try {
    const res = await transport(endpointUrl.href, {
      method: "POST",
      headers: {
        Authorization: `vapid t=${jwt}, k=${vapid.config.publicKey}`,
        TTL: String(options.ttl ?? 3600),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel().catch(() => {});
    const status = res.status;
    if (status >= 200 && status < 300) return { ok: true, status, gone: false, retryable: false };
    if (status === 404 || status === 410) return { ok: false, status, gone: true, retryable: false };
    return { ok: false, status, gone: false, retryable: status === 429 || status >= 500 };
  } catch {
    return { ok: false, status: 0, gone: false, retryable: true };
  }
}
