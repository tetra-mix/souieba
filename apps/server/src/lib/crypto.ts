/**
 * Workers と Node の両方で動くよう、Web Crypto だけを使う。
 * トークン・確認コード・招待コードは、DB にはハッシュだけを持つ。
 */
const enc = new TextEncoder();

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 推測できない秘密（トークン・コード）。prefix で種類が分かるようにする */
export function newSecret(prefix: string, bytes = 32): string {
  return `${prefix}_${b64url(randomBytes(bytes))}`;
}

/** 内部 ID（per_xxx など）。秘密ではない */
export function newId(prefix: string): string {
  return `${prefix}_${b64url(randomBytes(12))}`;
}

export async function sha256(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return b64url(d);
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource));
}

/** 長さが違っても時間が漏れないよう、両方をハッシュしてから比べる */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256Bytes(enc.encode(a)), sha256Bytes(enc.encode(b))]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0 && a.length === b.length;
}

export async function hmacSha256(key: Uint8Array, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}

/** 数字だけの確認コード（メール用）。剰余の偏りが出ないよう、範囲外の値は引き直す */
export function numericCode(digits: number): string {
  const max = 10 ** digits;
  const limit = Math.floor(0xffffffff / max) * max;
  for (;;) {
    const [v] = crypto.getRandomValues(new Uint32Array(1));
    if (v! < limit) return String(v! % max).padStart(digits, "0");
  }
}

/**
 * 保存時に暗号化する値（Webhook の署名用の秘密など）。鍵は SOUIEBA_SECRET_KEY（32 バイトの base64）。
 * 形式: v1.<iv base64url>.<暗号文 base64url>
 */
export class SecretBox {
  private keyPromise: Promise<CryptoKey>;

  constructor(rawKey: Uint8Array) {
    if (rawKey.length !== 32) throw new Error("SOUIEBA_SECRET_KEY は 32 バイトの base64 にしてください");
    this.keyPromise = crypto.subtle.importKey("raw", rawKey as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
  }

  async seal(plain: string, aad: string): Promise<string> {
    const iv = randomBytes(12);
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(aad) },
      await this.keyPromise,
      enc.encode(plain),
    );
    return `v1.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
  }

  async open(sealed: string, aad: string): Promise<string> {
    const [v, iv, ct] = sealed.split(".");
    if (v !== "v1" || !iv || !ct) throw new Error("暗号文の形式が不正です");
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64url(iv) as BufferSource, additionalData: enc.encode(aad) },
      await this.keyPromise,
      fromB64url(ct) as BufferSource,
    );
    return new TextDecoder().decode(pt);
  }
}
