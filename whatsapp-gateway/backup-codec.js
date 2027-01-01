import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const MAGIC = Buffer.from("FITNESS-WORLD-WA-AUTH-V1\0", "utf8");
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function parseBackupKey(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error("AUTH_BACKUP_KEY must be exactly 64 hexadecimal characters");
  }
  return Buffer.from(value, "hex");
}

export function encryptAuthBackup(plaintext, key) {
  if (!Buffer.isBuffer(plaintext)) throw new TypeError("Backup content must be a Buffer");
  assertBackupKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(MAGIC);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, ciphertext]);
}

export function decryptAuthBackup(encrypted, key) {
  assertBackupKey(key);
  if (!Buffer.isBuffer(encrypted) || encrypted.length < MAGIC.length + IV_BYTES + TAG_BYTES) {
    throw new Error("Encrypted auth backup is invalid or truncated");
  }
  if (!encrypted.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("Encrypted auth backup format is not recognized");
  }

  const ivStart = MAGIC.length;
  const tagStart = ivStart + IV_BYTES;
  const contentStart = tagStart + TAG_BYTES;
  const iv = encrypted.subarray(ivStart, tagStart);
  const tag = encrypted.subarray(tagStart, contentStart);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted.subarray(contentStart)), decipher.final()]);
}

function assertBackupKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error("Auth backup key must contain exactly 32 bytes");
  }
}
