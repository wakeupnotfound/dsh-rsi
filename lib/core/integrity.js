/**
 * Local integrity keys for dsh-rsi.
 *
 * A per-user secret (stored outside any workspace, default
 * ~/.dsh/storages/rsi/.integrity-key, mode 0600) is used to:
 *  - sign memory entries written by this plugin, so files planted in a cloned
 *    repository's `.rsi/memory` are recognised as untrusted and never injected
 *    into the system prompt;
 *  - issue verification receipts from `rsi_verify`, so `rsi_distill_memory`
 *    can only mark a lesson as verified when the verdict was actually parsed
 *    by the verifier runtime.
 *
 * When the key file cannot be written (sandbox), an in-process ephemeral key is
 * used: signatures and receipts then remain valid only for this process.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const DEFAULT_KEY_FILE = path.join(os.homedir(), '.dsh', 'storages', 'rsi', '.integrity-key');
export const DEFAULT_TEAM_IDENTITY_FILE = path.join(os.homedir(), '.dsh', 'storages', 'rsi', 'team_identity.json');
export const DEFAULT_PINNED_PUBKEYS_FILE = path.join(os.homedir(), '.dsh', 'storages', 'rsi', 'pinned_pubkeys.json');
export const TRUSTED_PUBKEYS_FILE = path.join('.rsi', 'trusted_pubkeys.json');

const keyrings = new Map();

/**
 * Compute SHA-256 fingerprint for an Ed25519 public key.
 * @param {string} publicKeyPem
 * @returns {string} e.g. "SHA256:7f9a1b..."
 */
export function computeKeyFingerprint(publicKeyPem) {
  if (!publicKeyPem || typeof publicKeyPem !== 'string') return '';
  const clean = publicKeyPem.replace(/-----[^\n]+-----/g, '').replace(/\s+/g, '');
  const hash = crypto.createHash('sha256').update(clean).digest('hex');
  return `SHA256:${hash.slice(0, 16)}`;
}

/**
 * Load locally pinned public keys from user's global directory.
 * @param {string} [pinnedFile]
 * @returns {Array<{fingerprint: string, id: string, pinnedAt: string, note?: string}>}
 */
export function loadPinnedPubkeys(pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE) {
  try {
    const raw = fs.readFileSync(pinnedFile, 'utf-8');
    const data = JSON.parse(raw);
    if (Array.isArray(data)) return data;
  } catch {}
  return [];
}

/**
 * Save locally pinned public keys.
 * @param {Array<object>} pinnedList
 * @param {string} [pinnedFile]
 */
export function savePinnedPubkeys(pinnedList, pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE) {
  fs.mkdirSync(path.dirname(pinnedFile), { recursive: true });
  fs.writeFileSync(pinnedFile, JSON.stringify(pinnedList, null, 2) + '\n', { mode: 0o600 });
  return pinnedList;
}

/**
 * Pin a public key locally on this machine (Trust on First Use / explicit confirmation).
 * @param {string} publicKey
 * @param {{id?: string, pinnedFile?: string, note?: string}} [options]
 */
export function pinPubkey(publicKey, { id = 'pinned-key', pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE, note = '' } = {}) {
  const fp = computeKeyFingerprint(publicKey);
  if (!fp) throw new Error('Cannot pin empty or invalid public key');
  const list = loadPinnedPubkeys(pinnedFile);
  const existingIdx = list.findIndex(k => k.fingerprint === fp);
  const record = {
    fingerprint: fp,
    id,
    pinnedAt: new Date().toISOString(),
    ...(note ? { note } : {})
  };
  if (existingIdx !== -1) {
    list[existingIdx] = { ...list[existingIdx], ...record };
  } else {
    list.push(record);
  }
  savePinnedPubkeys(list, pinnedFile);
  return record;
}

/**
 * Remove a pinned key by id or fingerprint.
 * @param {string} idOrFingerprint
 * @param {string} [pinnedFile]
 */
export function unpinPubkey(idOrFingerprint, pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE) {
  const list = loadPinnedPubkeys(pinnedFile);
  const filtered = list.filter(k => k.id !== idOrFingerprint && k.fingerprint !== idOrFingerprint);
  savePinnedPubkeys(filtered, pinnedFile);
  return filtered.length < list.length;
}

/**
 * Check whether a public key is pinned locally.
 * @param {string} publicKey
 * @param {string} [pinnedFile]
 * @returns {boolean}
 */
export function isPubkeyPinned(publicKey, pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE) {
  const fp = computeKeyFingerprint(publicKey);
  if (!fp) return false;
  const list = loadPinnedPubkeys(pinnedFile);
  return list.some(k => k.fingerprint === fp);
}

/**
 * Generate a new Ed25519 keypair for team memory attestation.
 * Pure native Node.js crypto, zero external dependencies.
 * @param {string} [keyId]
 */
export function generateTeamKeyPair(keyId) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  const id = keyId || `team_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  return {
    keyId: id,
    publicKey,
    privateKey,
    createdAt: new Date().toISOString()
  };
}

/**
 * Load team identity from JSON file.
 * @param {string} [filePath]
 */
export function loadTeamIdentity(filePath = DEFAULT_TEAM_IDENTITY_FILE) {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(raw);
    if (data && data.privateKey && data.publicKey) {
      return {
        keyId: String(data.keyId || 'team-member'),
        publicKey: String(data.publicKey),
        privateKey: String(data.privateKey),
        createdAt: data.createdAt || null
      };
    }
  } catch {}
  return null;
}

/**
 * Save team identity to JSON file with mode 0600.
 * Refuses to overwrite unless force=true.
 * @param {object} identity
 * @param {string} [filePath]
 * @param {{force?: boolean}} [options]
 */
export function saveTeamIdentity(identity, filePath = DEFAULT_TEAM_IDENTITY_FILE, { force = false } = {}) {
  if (!identity || !identity.privateKey || !identity.publicKey) {
    throw new Error('saveTeamIdentity requires identity with publicKey and privateKey');
  }
  if (!force && fs.existsSync(filePath)) {
    throw new Error(`Team identity already exists at ${filePath}. Pass force: true or --force to overwrite.`);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(identity, null, 2) + '\n', { mode: 0o600 });
  return identity;
}

/**
 * Ensure a team identity exists: loads existing or generates a fresh Ed25519 keypair.
 * @param {string} [filePath]
 * @param {string} [keyId]
 * @param {{force?: boolean}} [options]
 */
export function ensureTeamIdentity(filePath = DEFAULT_TEAM_IDENTITY_FILE, keyId, options = {}) {
  const existing = loadTeamIdentity(filePath);
  if (existing && !options.force) return existing;
  const fresh = generateTeamKeyPair(keyId);
  try {
    saveTeamIdentity(fresh, filePath, { force: options.force });
    pinPubkey(fresh.publicKey, { id: fresh.keyId, note: 'Local identity auto-pinned' });
  } catch {}
  return fresh;
}

/**
 * Load trusted team public keys from workspace `.rsi/trusted_pubkeys.json`.
 * Enriches each key with its fingerprint and local pinning status.
 * @param {string} workspaceRoot
 * @param {{pinnedFile?: string}} [options]
 * @returns {Array<{id: string, publicKey: string, fingerprint: string, pinned: boolean, addedAt?: string, note?: string}>}
 */
export function loadTrustedPubkeys(workspaceRoot, { pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE } = {}) {
  if (!workspaceRoot) return [];
  const p = path.join(workspaceRoot, TRUSTED_PUBKEYS_FILE);
  let rawKeys = [];
  try {
    const text = fs.readFileSync(p, 'utf-8');
    const data = JSON.parse(text);
    if (Array.isArray(data)) {
      rawKeys = data.map(item => {
        if (typeof item === 'string') return { id: 'anonymous', publicKey: item };
        return {
          id: String(item.id || item.keyId || 'anonymous'),
          publicKey: String(item.publicKey || item.pubkey || ''),
          addedAt: item.addedAt || null,
          note: item.note || ''
        };
      });
    } else if (data && typeof data === 'object') {
      if (Array.isArray(data.keys)) {
        rawKeys = data.keys.map(item => ({
          id: String(item.id || item.keyId || 'anonymous'),
          publicKey: String(item.publicKey || item.pubkey || ''),
          addedAt: item.addedAt || null,
          note: item.note || ''
        }));
      } else {
        for (const [k, v] of Object.entries(data)) {
          if (typeof v === 'string') rawKeys.push({ id: k, publicKey: v });
          else if (v && typeof v.publicKey === 'string') rawKeys.push({ id: k, ...v });
        }
      }
    }
  } catch {}

  const pinnedList = loadPinnedPubkeys(pinnedFile);
  const pinnedFps = new Set(pinnedList.map(k => k.fingerprint));

  return rawKeys
    .filter(k => k.publicKey && k.publicKey.trim().length > 0)
    .map(k => {
      const fp = computeKeyFingerprint(k.publicKey);
      return {
        ...k,
        publicKey: k.publicKey.trim(),
        fingerprint: fp,
        pinned: pinnedFps.has(fp)
      };
    });
}

/**
 * Save trusted team public keys to workspace `.rsi/trusted_pubkeys.json`.
 * @param {string} workspaceRoot
 * @param {Array<object>} pubkeysList
 */
export function saveTrustedPubkeys(workspaceRoot, pubkeysList) {
  if (!workspaceRoot) throw new Error('saveTrustedPubkeys requires workspaceRoot');
  const p = path.join(workspaceRoot, TRUSTED_PUBKEYS_FILE);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const cleanList = (pubkeysList || []).map(({ id, publicKey, addedAt, note }) => ({
    id,
    publicKey,
    ...(addedAt ? { addedAt } : {}),
    ...(note ? { note } : {})
  }));
  fs.writeFileSync(p, JSON.stringify(cleanList, null, 2) + '\n', 'utf-8');
  return cleanList;
}

/**
 * Add or update a trusted team public key in workspace `.rsi/trusted_pubkeys.json`.
 * Optionally auto-pins the key locally.
 * @param {string} workspaceRoot
 * @param {{id?: string, publicKey: string, note?: string, autoPin?: boolean, pinnedFile?: string}} entry
 */
export function addTrustedPubkey(workspaceRoot, { id, publicKey, note = '', autoPin = false, pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE }) {
  if (!workspaceRoot) throw new Error('addTrustedPubkey requires workspaceRoot');
  if (!publicKey || typeof publicKey !== 'string') throw new Error('addTrustedPubkey requires publicKey string');
  const cleanKey = publicKey.trim();
  const list = loadTrustedPubkeys(workspaceRoot, { pinnedFile });
  const keyId = id || `key_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const fp = computeKeyFingerprint(cleanKey);

  const existingIdx = list.findIndex(k => k.id === keyId || k.publicKey === cleanKey);
  const record = {
    id: keyId,
    publicKey: cleanKey,
    addedAt: new Date().toISOString(),
    ...(note ? { note } : {})
  };
  if (existingIdx !== -1) {
    list[existingIdx] = { ...list[existingIdx], ...record };
  } else {
    list.push(record);
  }
  saveTrustedPubkeys(workspaceRoot, list);

  if (autoPin) {
    pinPubkey(cleanKey, { id: keyId, pinnedFile, note });
  }

  return { ...record, fingerprint: fp, pinned: autoPin || isPubkeyPinned(cleanKey, pinnedFile) };
}

/**
 * Sign payload using Ed25519 private key.
 * @param {string} payload
 * @param {string} privateKeyPem
 * @returns {string|null} base64url-encoded signature
 */
export function signWithEd25519(payload, privateKeyPem) {
  if (!payload || !privateKeyPem) return null;
  const sig = crypto.sign(null, Buffer.from(String(payload), 'utf8'), privateKeyPem);
  return sig.toString('base64url');
}

/**
 * Verify Ed25519 signature against a public key.
 * @param {string} payload
 * @param {string} signature - base64url-encoded signature
 * @param {string} publicKeyPem
 * @returns {boolean}
 */
export function verifyWithEd25519(payload, signature, publicKeyPem) {
  if (!payload || !signature || !publicKeyPem) return false;
  try {
    const sigBuf = Buffer.from(String(signature), 'base64url');
    return crypto.verify(null, Buffer.from(String(payload), 'utf8'), publicKeyPem, sigBuf);
  } catch {
    return false;
  }
}

/**
 * Verify signature against an array of trusted public keys.
 * Enforces key pinning by default: unpinned keys cannot attest trust.
 * @param {string} payload
 * @param {string} signature
 * @param {Array<object|string>} trustedKeys
 * @param {{requirePinned?: boolean, pinnedFile?: string}} [options]
 * @returns {{valid: boolean, signer: string, fingerprint: string, pinned: boolean}|null}
 */
export function verifyTeamAttestation(payload, signature, trustedKeys = [], { requirePinned = true, pinnedFile = DEFAULT_PINNED_PUBKEYS_FILE } = {}) {
  if (!payload || !signature || !Array.isArray(trustedKeys) || trustedKeys.length === 0) {
    return null;
  }
  for (const k of trustedKeys) {
    const pubPem = typeof k === 'string' ? k : (k.publicKey || k.pubkey);
    if (!pubPem) continue;

    const isPinned = isPubkeyPinned(pubPem, pinnedFile);

    // Security Anchor: Unpinned workspace keys cannot attest trust without explicit local approval
    if (requirePinned && !isPinned) {
      continue;
    }

    if (verifyWithEd25519(payload, signature, pubPem)) {
      const fp = computeKeyFingerprint(pubPem);
      const signer = (typeof k === 'object' && k.id) ? k.id : 'team-member';
      return { valid: true, signer, fingerprint: fp, pinned: isPinned };
    }
  }
  return null;
}

export class Keyring {
  constructor(keyFile = DEFAULT_KEY_FILE, { teamIdentityFile = DEFAULT_TEAM_IDENTITY_FILE, teamIdentity = null } = {}) {
    this.keyFile = keyFile;
    this.key = null;
    this.ephemeral = false;
    this.teamIdentityFile = teamIdentityFile;
    this.teamIdentity = teamIdentity || null;
  }

  /** Shared keyring per key file, so memory banks and receipts agree within a process. */
  static for(keyFile = DEFAULT_KEY_FILE, options = {}) {
    const resolved = path.resolve(keyFile);
    if (!keyrings.has(resolved)) keyrings.set(resolved, new Keyring(resolved, options));
    return keyrings.get(resolved);
  }

  getTeamIdentity({ create = false, keyId, force = false } = {}) {
    if (this.teamIdentity && !force) return this.teamIdentity;
    if (this.teamIdentityFile) {
      this.teamIdentity = loadTeamIdentity(this.teamIdentityFile);
      if (this.teamIdentity && !force) return this.teamIdentity;
      if (create) {
        this.teamIdentity = ensureTeamIdentity(this.teamIdentityFile, keyId, { force });
        return this.teamIdentity;
      }
    }
    return null;
  }

  signTeam(payload, { create = false, keyId } = {}) {
    const ident = this.getTeamIdentity({ create, keyId });
    if (!ident || !ident.privateKey) return null;
    return {
      signature: signWithEd25519(payload, ident.privateKey),
      signer: ident.keyId || 'team'
    };
  }

  /**
   * Load the key. With `create: false` (read paths) a missing key returns null
   * and nothing is written to disk.
   */
  getKey({ create = false } = {}) {
    if (this.key) return this.key;
    try {
      const hex = fs.readFileSync(this.keyFile, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        this.key = Buffer.from(hex, 'hex');
        return this.key;
      }
    } catch {}
    if (!create) return null;
    const fresh = crypto.randomBytes(32);
    try {
      fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
      // 'wx' never clobbers a key created concurrently by another process.
      fs.writeFileSync(this.keyFile, fresh.toString('hex') + '\n', { mode: 0o600, flag: 'wx' });
      this.key = fresh;
    } catch (err) {
      if (err?.code === 'EEXIST') return this.getKey({ create: false }) || this.useEphemeral(fresh);
      this.useEphemeral(fresh);
    }
    return this.key;
  }

  useEphemeral(key) {
    this.key = key;
    this.ephemeral = true;
    return key;
  }

  sign(payload, { create = false } = {}) {
    const key = this.getKey({ create });
    if (!key) return null;
    return crypto.createHmac('sha256', key).update(String(payload)).digest('hex');
  }

  verify(payload, signature) {
    if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) return false;
    const expected = this.sign(payload);
    if (!expected) return false;
    return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
  }
}

const sha256 = s => crypto.createHash('sha256').update(String(s ?? '')).digest('hex');

export function normalizeTarget(target) {
  return String(target ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/\/$/, '')
    .toLowerCase();
}

/**
 * Issue a receipt binding a parsed verdict to the exact report text and target.
 * Format: base64url(JSON{id,v,h,t,th,ws,wp}).hmac
 */
export function createReceipt(keyring, { verdict, report, target, receiptId, createdAt, workspaceSnapshot, workspacePolluted }) {
  const t = typeof createdAt === 'number' ? createdAt : Date.now();
  const id = receiptId || `rcpt_${t}_${crypto.randomBytes(4).toString('hex')}`;
  const payload = {
    id,
    v: verdict,
    h: sha256(report),
    t
  };
  if (target !== undefined && target !== null && String(target).trim()) {
    payload.th = sha256(normalizeTarget(target));
  }
  if (workspaceSnapshot) {
    payload.ws = String(workspaceSnapshot);
  }
  if (typeof workspacePolluted === 'boolean') {
    payload.wp = workspacePolluted;
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = keyring.sign(`receipt:${body}`, { create: true });
  return `${body}.${sig}`;
}

/**
 * Validate a receipt; returns `{ valid, receiptId?, verdict?, reportSha?, targetHash?, issuedAt?, reportMatches?, workspaceSnapshot?, workspacePolluted?, reason? }`.
 * Enforces HMAC signature, 24-hour expiration, and target binding when provided.
 */
export function verifyReceipt(keyring, receipt, { report, target, maxAgeMs = 24 * 3600 * 1000 } = {}) {
  if (typeof receipt !== 'string' || !receipt.includes('.')) return { valid: false, reason: 'missing or malformed receipt' };
  const [body, sig] = receipt.split('.');
  if (!keyring.verify(`receipt:${body}`, sig)) return { valid: false, reason: 'receipt signature invalid (not issued by this rsi_verify runtime)' };
  let data;
  try { data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return { valid: false, reason: 'receipt payload unreadable' }; }
  if (!['PASS', 'FAIL', 'UNVERIFIED'].includes(data?.v)) return { valid: false, reason: 'receipt verdict unknown' };

  // Check 24-hour expiration
  const age = Date.now() - (Number(data?.t) || 0);
  if (maxAgeMs && age > maxAgeMs) {
    return {
      valid: false,
      reason: `receipt expired (age: ${Math.round(age / 3600000)}h, max allowed: ${Math.round(maxAgeMs / 3600000)}h)`
    };
  }

  // Check target binding if target is specified
  if (target !== undefined && target !== null && String(target).trim()) {
    const expectedHash = sha256(normalizeTarget(target));
    if (!data.th) {
      return { valid: false, reason: 'receipt lacks target binding (th)' };
    }
    if (data.th !== expectedHash) {
      return { valid: false, reason: 'receipt target mismatch (receipt was issued for a different target)' };
    }
  }

  const reportMatches = typeof report === 'string' && report.trim() ? sha256(report) === data.h : null;
  return {
    valid: true,
    receiptId: data.id,
    verdict: data.v,
    reportSha: data.h,
    targetHash: data.th,
    issuedAt: data.t,
    reportMatches,
    workspaceSnapshot: data.ws || null,
    workspacePolluted: Boolean(data.wp)
  };
}
