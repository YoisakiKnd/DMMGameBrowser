import type { EncryptedEnvelope, SyncPayload } from "./types";

const PBKDF2_ITERATIONS = 120_000;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * End-to-end encrypts a SyncPayload (config + whitelisted cookies) using
 * AES-256-GCM before uploading to WebDAV / Cloudflare R2 / Git.
 */
export async function encryptSyncPayload(
  payload: SyncPayload,
  passphrase: string
): Promise<EncryptedEnvelope> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);

  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    plaintext
  );

  return {
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    saltB64: toBase64(salt),
    ivB64: toBase64(iv),
    ciphertextB64: toBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptSyncPayload(
  envelope: EncryptedEnvelope,
  passphrase: string
): Promise<SyncPayload> {
  const salt = fromBase64(envelope.saltB64);
  const iv = fromBase64(envelope.ivB64);
  const ciphertext = fromBase64(envelope.ciphertextB64);
  const key = await deriveAesKey(passphrase, salt, envelope.iterations);

  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    ciphertext as BufferSource
  );

  return JSON.parse(new TextDecoder().decode(decrypted)) as SyncPayload;
}

export interface WebDavSyncConfig {
  /** Full remote file URL, e.g. https://dav.example.com/dgb/profile.enc.json */
  endpointUrl: string;
  username: string;
  password: string;
  passphrase: string;
}

export class WebDavSyncClient {
  constructor(private readonly config: WebDavSyncConfig) {}

  private authHeader(): string {
    return "Basic " + btoa(`${this.config.username}:${this.config.password}`);
  }

  async push(payload: SyncPayload): Promise<void> {
    const envelope = await encryptSyncPayload(payload, this.config.passphrase);
    const res = await fetch(this.config.endpointUrl, {
      method: "PUT",
      headers: {
        Authorization: this.authHeader(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(envelope),
    });

    if (!res.ok) {
      throw new Error(`WebDAV push failed: ${res.status} ${res.statusText}`);
    }
  }

  async pull(): Promise<SyncPayload | null> {
    const res = await fetch(this.config.endpointUrl, {
      method: "GET",
      headers: {
        Authorization: this.authHeader(),
      },
    });

    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`WebDAV pull failed: ${res.status} ${res.statusText}`);
    }

    const envelope = (await res.json()) as EncryptedEnvelope;
    return decryptSyncPayload(envelope, this.config.passphrase);
  }
}
