/**
 * テスト用のソフトウェア Passkey（ES256・attestation "none"）。
 * WebAuthn の登録・認証の応答を、ブラウザと同じ形（JSON）で作る。
 */
import { webcrypto } from "node:crypto";

const subtle = webcrypto.subtle;
const enc = new TextEncoder();

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

/** 必要な分だけの CBOR エンコーダ（整数・バイト列・文字列・マップ） */
function cbor(v: unknown): Uint8Array {
  const head = (major: number, n: number): number[] => {
    if (n < 24) return [(major << 5) | n];
    if (n < 256) return [(major << 5) | 24, n];
    if (n < 65536) return [(major << 5) | 25, n >> 8, n & 0xff];
    return [(major << 5) | 26, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  };
  if (typeof v === "number") return Uint8Array.from(v >= 0 ? head(0, v) : head(1, -1 - v));
  if (typeof v === "string") {
    const b = enc.encode(v);
    return Uint8Array.from([...head(3, b.length), ...b]);
  }
  if (v instanceof Uint8Array) return Uint8Array.from([...head(2, v.length), ...v]);
  if (v instanceof Map) {
    const parts: number[] = [...head(5, v.size)];
    for (const [k, val] of v) parts.push(...cbor(k), ...cbor(val));
    return Uint8Array.from(parts);
  }
  throw new Error("unsupported");
}

function u32(n: number) {
  return [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/** WebCrypto の ECDSA 署名（r||s）を DER にする */
function toDer(sig: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let x = b.slice(i);
    if (x[0]! & 0x80) x = Uint8Array.from([0, ...x]);
    return [0x02, x.length, ...x];
  };
  const r = int(sig.slice(0, 32));
  const s = int(sig.slice(32));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}

export class SoftAuthenticator {
  private keyPair!: CryptoKeyPair;
  readonly credentialId = webcrypto.getRandomValues(new Uint8Array(16));
  private counter = 0;
  userHandle: string | null = null;

  constructor(
    private readonly rpId: string,
    private readonly origin: string,
  ) {}

  async init() {
    this.keyPair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    return this;
  }

  get id() {
    return b64url(this.credentialId);
  }

  private async rpIdHash() {
    return new Uint8Array(await subtle.digest("SHA-256", enc.encode(this.rpId)));
  }

  async register(options: { challenge: string; user: { id: string } }, opts: { origin?: string; uv?: boolean } = {}) {
    this.userHandle = options.user.id;
    const jwk = await subtle.exportKey("jwk", this.keyPair.publicKey);
    const cose = cbor(
      new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(Buffer.from(jwk.x!, "base64url"))],
        [-3, new Uint8Array(Buffer.from(jwk.y!, "base64url"))],
      ]),
    );
    const flags = 0x01 | (opts.uv === false ? 0 : 0x04) | 0x40;
    const authData = Uint8Array.from([
      ...(await this.rpIdHash()),
      flags,
      ...u32(this.counter),
      ...new Uint8Array(16),
      0,
      this.credentialId.length,
      ...this.credentialId,
      ...cose,
    ]);
    const clientData = enc.encode(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: opts.origin ?? this.origin, crossOrigin: false }));
    const attestationObject = cbor(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
      response: { clientDataJSON: b64url(clientData), attestationObject: b64url(attestationObject), transports: ["internal"] },
    };
  }

  async authenticate(options: { challenge: string }, opts: { origin?: string } = {}) {
    this.counter++;
    const authData = Uint8Array.from([...(await this.rpIdHash()), 0x05, ...u32(this.counter)]);
    const clientData = enc.encode(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: opts.origin ?? this.origin, crossOrigin: false }));
    const hash = new Uint8Array(await subtle.digest("SHA-256", clientData));
    const sig = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keyPair.privateKey, Uint8Array.from([...authData, ...hash])));
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
      response: { clientDataJSON: b64url(clientData), authenticatorData: b64url(authData), signature: b64url(toDer(sig)), userHandle: this.userHandle },
    };
  }
}
