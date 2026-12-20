/**
 * Security & Cryptography Utilities for AnbarMeh ERP
 * - SHA-256 Salted Password Hashing & Verification
 * - Brute-Force Rate Limiting & Account Lockout
 * - Password Strength Analyzer
 * - User Password Migration to Cryptographic Hash
 */

import { User } from '../types';

const GLOBAL_SALT = 'anbarmeh_secure_salt_v2026_';

/**
 * Normalizes Persian and Arabic numbers to standard English digits (0-9)
 */
export function toEnglishDigits(str: string): string {
  if (!str) return '';
  return str
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 1776))
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 1632));
}

/**
 * Converts English digits (0-9) to standard Persian digits (۰-۹)
 */
export function toPersianDigits(str: string): string {
  if (!str) return '';
  return str.replace(/[0-9]/g, d => String.fromCharCode(d.charCodeAt(0) + 1728));
}

/**
 * Normalizes usernames: trims, lowercases, standardizes Persian/Arabic chars and digits
 */
export function normalizeUsername(u: string | undefined): string {
  if (!u) return '';
  return toEnglishDigits(String(u))
    .trim()
    .toLowerCase()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک');
}

// Simple and robust SHA-256 implementation (works in browser & node without external dependencies)
export async function sha256(message: string): Promise<string> {
  // Use Web Crypto API if available
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    try {
      const msgUint8 = new TextEncoder().encode(message);
      const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    } catch {
      // Fallback below
    }
  }

  // Pure JS fallback implementation of SHA-256 for environments where crypto.subtle is not accessible
  return sha256PureJs(message);
}

// Synchronous fast hash for instant UI checks
export function sha256Sync(message: string): string {
  return sha256PureJs(message);
}

function utf8EncodeBytes(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) {
      bytes.push(c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c < 0xd800 || c >= 0xe000) {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    } else {
      i++;
      c = 0x10000 + (((c & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff));
      bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return bytes;
}

function sha256PureJs(inputStr: string): string {
  function rightRotate(value: number, amount: number) {
    return (value >>> amount) | (value << (32 - amount));
  }
  
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let i = 0, j = 0;
  let result = '';

  const words: number[] = [];
  const utf8Bytes = typeof TextEncoder !== 'undefined' 
    ? Array.from(new TextEncoder().encode(inputStr)) 
    : utf8EncodeBytes(inputStr);
  const bitLength = utf8Bytes.length * 8;
  
  let hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;

  const isComposite: Record<number, boolean> = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (i = 0; i < 313; i += candidate) {
        isComposite[i] = true;
      }
      hash[primeCounter] = (mathPow(candidate, .5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1/3) * maxWord) | 0;
    }
  }
  
  utf8Bytes.push(0x80);
  while ((utf8Bytes.length % 64) !== 56) {
    utf8Bytes.push(0);
  }

  for (i = 0; i < utf8Bytes.length; i++) {
    words[i >> 2] |= utf8Bytes[i] << ((3 - i % 4) * 8);
  }
  words[words.length] = ((bitLength / maxWord) | 0);
  words[words.length] = (bitLength);
  
  for (j = 0; j < words.length;) {
    const w = words.slice(j, j += 16);
    const oldHash = hash;
    hash = hash.slice(0, 8);
    
    for (i = 0; i < 64; i++) {
      const w15 = w[i - 15], w2 = w[i - 2];
      const s0 = rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3);
      const s1 = rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10);
      const ch = (hash[4] & hash[5]) ^ (~hash[4] & hash[6]);
      const maj = (hash[0] & hash[1]) ^ (hash[0] & hash[2]) ^ (hash[1] & hash[2]);
      const temp1 = hash[7] + (rightRotate(hash[4], 6) ^ rightRotate(hash[4], 11) ^ rightRotate(hash[4], 25)) + ch + k[i] + (w[i] = (i < 16) ? w[i] : (w[i - 16] + s0 + w[i - 7] + s1) | 0);
      const temp2 = (rightRotate(hash[0], 2) ^ rightRotate(hash[0], 13) ^ rightRotate(hash[0], 22)) + maj;
      
      hash = [(temp1 + temp2) | 0, hash[0], hash[1], hash[2], (hash[3] + temp1) | 0, hash[4], hash[5], hash[6]];
    }
    
    for (i = 0; i < 8; i++) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }
  
  for (i = 0; i < 8; i++) {
    for (j = 3; j >= 0; j--) {
      const b = (hash[i] >> (8 * j)) & 255;
      result += ((b < 16) ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

/**
 * Creates a salted SHA-256 hash of a password.
 * Accepts any plain password (including Persian numbers/characters).
 */
export function hashPassword(plainPassword: string, usernameSalt = ''): string {
  if (!plainPassword) return '';
  const cleanPass = plainPassword.trim();
  const cleanSalt = normalizeUsername(usernameSalt);
  const salt = `${GLOBAL_SALT}${cleanSalt}`;
  return `sha256$${sha256Sync(cleanPass + ':' + salt)}`;
}

/**
 * Checks if a stored password string is already in hashed format
 */
export function isPasswordHashed(storedPass: string | undefined): boolean {
  if (!storedPass) return false;
  if (storedPass.startsWith('scrypt$') && storedPass.length >= 90) return true;
  return storedPass.startsWith('sha256$') && storedPass.length >= 64;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/**
 * Verifies a plain password against the stored credential.
 * Intelligently handles:
 * - Persian numbers (۱۲۳) vs English digits (123)
 * - Trailing/leading whitespace
 * - Legacy salted SHA-256 or plaintext credentials
 */
export function verifyPassword(plainPassword: string, storedPasswordOrHash: string | undefined, username = ''): boolean {
  if (!storedPasswordOrHash) return false;
  if (!plainPassword) return false;

  const rawPass = plainPassword.trim();
  const normalizedDigitsPass = toEnglishDigits(rawPass);
  const persianDigitsPass = toPersianDigits(rawPass);
  const cleanUsername = normalizeUsername(username);

  // Fail closed on incomplete/corrupted password records instead of bypassing auth
  if (storedPasswordOrHash === 'sha256$' || storedPasswordOrHash === 'sha256' || storedPasswordOrHash.trim() === '') {
    return false;
  }

  // Case 1: Stored as SHA-256 hash (constant-time string comparison)
  if (isPasswordHashed(storedPasswordOrHash)) {
    const h1 = hashPassword(rawPass, cleanUsername);
    if (constantTimeStringEqual(h1, storedPasswordOrHash)) return true;

    if (normalizedDigitsPass !== rawPass) {
      const h2 = hashPassword(normalizedDigitsPass, cleanUsername);
      if (constantTimeStringEqual(h2, storedPasswordOrHash)) return true;
    }

    if (persianDigitsPass !== rawPass) {
      const hPersian = hashPassword(persianDigitsPass, cleanUsername);
      if (constantTimeStringEqual(hPersian, storedPasswordOrHash)) return true;
    }

    if (username && username !== cleanUsername) {
      const h3 = hashPassword(rawPass, username);
      if (constantTimeStringEqual(h3, storedPasswordOrHash)) return true;

      const h4 = hashPassword(normalizedDigitsPass, username);
      if (constantTimeStringEqual(h4, storedPasswordOrHash)) return true;

      const h5 = hashPassword(persianDigitsPass, username);
      if (constantTimeStringEqual(h5, storedPasswordOrHash)) return true;
    }

    return false;
  }

  // Case 2: Legacy unhashed password (constant-time comparison)
  const storedTrimmed = storedPasswordOrHash.trim();
  const storedNormalized = toEnglishDigits(storedTrimmed);
  const storedPersian = toPersianDigits(storedTrimmed);

  if (constantTimeStringEqual(rawPass, storedTrimmed)) return true;
  if (constantTimeStringEqual(normalizedDigitsPass, storedTrimmed)) return true;
  if (constantTimeStringEqual(persianDigitsPass, storedTrimmed)) return true;
  if (constantTimeStringEqual(rawPass, storedNormalized)) return true;
  if (constantTimeStringEqual(normalizedDigitsPass, storedNormalized)) return true;
  if (constantTimeStringEqual(rawPass, storedPersian)) return true;
  if (constantTimeStringEqual(persianDigitsPass, storedPersian)) return true;

  return false;
}

/**
 * Ensures all users in the system have their passwords safely hashed
 */
export function ensureUsersPasswordsHashed(usersList: User[]): User[] {
  return usersList.map(u => {
    if (!u.password || u.password === 'sha256$' || u.password === 'sha256') {
      return { ...u, password: '' };
    }
    if (!isPasswordHashed(u.password)) {
      return { ...u, password: hashPassword(u.password, u.username) };
    }
    return u;
  });
}

/**
 * Brute-Force Rate Limiter for Login Protection
 */
interface FailedAttemptRecord {
  attempts: number;
  lockoutCount: number;
  lockedUntil: number | null;
  lastAttemptAt: number;
}

const MAX_FAILED_ATTEMPTS = 5;
const BASE_LOCKOUT_DURATION_MS = 60 * 1000; // 60s -> 5m -> 15m escalating lockout
const MAX_LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const ATTEMPT_RESET_TIME_MS = 15 * 60 * 1000; // 15 minutes reset window
const MAX_FAILED_ATTEMPT_ENTRIES = 20000;

const failedAttemptsMap = new Map<string, FailedAttemptRecord>();

function pruneFailedAttemptsMap(now: number): void {
  if (failedAttemptsMap.size < MAX_FAILED_ATTEMPT_ENTRIES) return;
  for (const [k, rec] of failedAttemptsMap.entries()) {
    if ((!rec.lockedUntil || rec.lockedUntil <= now) && now - rec.lastAttemptAt >= ATTEMPT_RESET_TIME_MS) {
      failedAttemptsMap.delete(k);
    }
    if (failedAttemptsMap.size < MAX_FAILED_ATTEMPT_ENTRIES * 0.8) break;
  }
  while (failedAttemptsMap.size >= MAX_FAILED_ATTEMPT_ENTRIES) {
    const oldestKey = failedAttemptsMap.keys().next().value;
    if (oldestKey === undefined) break;
    failedAttemptsMap.delete(oldestKey);
  }
}

export function getAccountLockoutStatus(username: string): { isLocked: boolean; remainingSeconds: number } {
  const key = username.trim().toLowerCase().slice(0, 128);
  const record = failedAttemptsMap.get(key);
  if (!record) return { isLocked: false, remainingSeconds: 0 };

  const now = Date.now();
  if (record.lockedUntil && record.lockedUntil > now) {
    const remainingSeconds = Math.ceil((record.lockedUntil - now) / 1000);
    return { isLocked: true, remainingSeconds };
  }

  if (record.lockedUntil && record.lockedUntil <= now) {
    if (now - record.lastAttemptAt >= ATTEMPT_RESET_TIME_MS) {
      failedAttemptsMap.delete(key);
    } else {
      // Lockout expired, allow next cycle while retaining escalation count
      failedAttemptsMap.set(key, {
        attempts: 0,
        lockoutCount: record.lockoutCount,
        lockedUntil: null,
        lastAttemptAt: record.lastAttemptAt,
      });
    }
  }

  return { isLocked: false, remainingSeconds: 0 };
}

export function recordFailedLogin(username: string): { isNowLocked: boolean; attemptsLeft: number; remainingSeconds: number } {
  const key = username.trim().toLowerCase().slice(0, 128);
  const now = Date.now();
  pruneFailedAttemptsMap(now);
  const existing = failedAttemptsMap.get(key);

  let attempts = 1;
  let lockoutCount = 0;
  if (existing && now - existing.lastAttemptAt < ATTEMPT_RESET_TIME_MS) {
    attempts = existing.attempts + 1;
    lockoutCount = existing.lockoutCount || 0;
  }

  if (attempts >= MAX_FAILED_ATTEMPTS) {
    const nextLockoutCount = lockoutCount + 1;
    const durationMs = Math.min(
      MAX_LOCKOUT_DURATION_MS,
      nextLockoutCount === 1
        ? BASE_LOCKOUT_DURATION_MS
        : nextLockoutCount === 2
        ? 5 * 60 * 1000
        : MAX_LOCKOUT_DURATION_MS
    );
    const lockedUntil = now + durationMs;
    failedAttemptsMap.set(key, {
      attempts,
      lockoutCount: nextLockoutCount,
      lockedUntil,
      lastAttemptAt: now,
    });
    return { isNowLocked: true, attemptsLeft: 0, remainingSeconds: Math.ceil(durationMs / 1000) };
  }

  failedAttemptsMap.set(key, { attempts, lockoutCount, lockedUntil: null, lastAttemptAt: now });
  return { isNowLocked: false, attemptsLeft: MAX_FAILED_ATTEMPTS - attempts, remainingSeconds: 0 };
}

export function recordSuccessfulLogin(username: string): void {
  const key = username.trim().toLowerCase().slice(0, 128);
  failedAttemptsMap.delete(key);
}

/**
 * Password Strength Evaluator (returns score 0-4 and descriptive label)
 */
export function evaluatePasswordStrength(password: string): {
  score: number; // 0 to 4
  labelFa: string;
  labelEn: string;
  label: string;
  color: string;
  feedback: string[];
} {
  if (!password) {
    return { score: 0, labelFa: 'خیلی ضعیف', labelEn: 'Very Weak', label: 'خیلی ضعیف', color: 'bg-slate-300 text-slate-700', feedback: [] };
  }

  let score = 0;
  const feedback: string[] = [];

  if (password.length >= 6) score++;
  if (password.length >= 10) score++;
  if (/[A-Z]/.test(password) || /[a-z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;

  const normalizedScore = Math.min(4, Math.max(1, score - 1));

  switch (normalizedScore) {
    case 1:
      return { score: 1, labelFa: 'ضعیف', labelEn: 'Weak', label: 'ضعیف', color: 'bg-rose-500 text-white', feedback: ['افزایش طول به حداقل ۸ کاراکتر'] };
    case 2:
      return { score: 2, labelFa: 'متوسط', labelEn: 'Fair', label: 'متوسط', color: 'bg-amber-500 text-white', feedback: ['ترکیب حروف و اعداد'] };
    case 3:
      return { score: 3, labelFa: 'خوب', labelEn: 'Good', label: 'خوب', color: 'bg-indigo-500 text-white', feedback: ['استفاده از کاراکترهای خاص'] };
    case 4:
    default:
      return { score: 4, labelFa: 'بسیار قوی و امن', labelEn: 'Strong', label: 'بسیار قوی و امن', color: 'bg-emerald-500 text-white', feedback: [] };
  }
}

/**
 * Format Rial numbers with comma grouping and symbol
 */
export function formatCurrency(amount: number | undefined | null, currency = 'ریال'): string {
  if (amount === undefined || amount === null || isNaN(amount)) return '۰ ' + currency;
  return `${Math.round(amount).toLocaleString('fa-IR')} ${currency}`;
}

/**
 * XSS & HTML Injection Sanitizer for user input strings
 * Neutralizes scripts, javascript: pseudo protocols, and malicious event handlers
 */
const RE_SUSPICIOUS_INPUT = /[<]|javascript:|vbscript:|data:text\/html|\bon\w+\s*=/i;
const RE_SCRIPT_TAG = /<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi;
const RE_IFRAME_TAG = /<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi;
const RE_EMBED_TAG = /<embed\b[^<]*(?:(?!<\/embed>)<[^<]*)*<\/embed>/gi;
const RE_OBJECT_TAG = /<object\b[^<]*(?:(?!<\/object>)<[^<]*)*<\/object>/gi;
const RE_EVENT_ATTR = /\bon\w+\s*=\s*(?:'[^']*'|"[^"]*"|[^\s>]+)/gi;
const RE_JS_URI = /javascript:/gi;
const RE_VBS_URI = /vbscript:/gi;
const RE_DATA_HTML = /data:text\/html/gi;

export function sanitizeInputString(input: unknown): string {
  if (typeof input !== 'string') return typeof input === 'number' ? String(input) : '';
  if (!RE_SUSPICIOUS_INPUT.test(input)) return input;

  return input
    .replace(RE_SCRIPT_TAG, '')   // Remove <script> tags
    .replace(RE_IFRAME_TAG, '')   // Remove <iframe> tags
    .replace(RE_EMBED_TAG, '')    // Remove <embed> tags
    .replace(RE_OBJECT_TAG, '')   // Remove <object> tags
    .replace(RE_EVENT_ATTR, '')   // Remove on* event attributes (onload, onerror, etc.)
    .replace(RE_JS_URI, 'blocked-scheme:')     // Neutralize javascript: URI
    .replace(RE_VBS_URI, 'blocked-scheme:')    // Neutralize vbscript: URI
    .replace(RE_DATA_HTML, 'blocked-data:');   // Neutralize data:text/html
}

/**
 * Deep Recursive Payload Sanitizer
 * Recursively scrubs objects and arrays against XSS and Prototype Pollution
 */
export function sanitizePayload<T>(payload: T): T {
  if (payload === null || payload === undefined) return payload;
  if (typeof payload === 'string') {
    return sanitizeInputString(payload) as unknown as T;
  }
  if (Array.isArray(payload)) {
    return payload.map(item => sanitizePayload(item)) as unknown as T;
  }
  if (typeof payload === 'object') {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(payload)) {
      // Prototype pollution defense: skip __proto__, constructor, prototype
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      cleaned[key] = sanitizePayload(value);
    }
    return cleaned as T;
  }
  return payload;
}

/**
 * Cryptographically Secure Token Generator
 */
export function generateSecureToken(length: number = 32): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const array = new Uint8Array(length);
    globalThis.crypto.getRandomValues(array);
    return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Cryptographic random generator is unavailable in this runtime.');
}

/**
 * Security Compliance & Shield Diagnostics
 */
export interface SecurityShieldStatus {
  id: string;
  nameFa: string;
  descriptionFa: string;
  status: 'ACTIVE' | 'ENFORCED' | 'WARNING';
  category: 'NETWORK' | 'CRYPTO' | 'AUTH' | 'INPUT' | 'AUDIT';
}

export const ACTIVE_SECURITY_SHIELDS: SecurityShieldStatus[] = [
  {
    id: 'shield-headers',
    nameFa: 'سپر حفاظتی هدرهای امنیتی HTTP (HSTS, CSP, NoSniff, SameOrigin)',
    descriptionFa: 'جلوگیری از حملات Clickjacking، تزریق MIME و مسدودسازی سرقت داده در مرورگر با هدرهای استاندارد OWASP',
    status: 'ENFORCED',
    category: 'NETWORK'
  },
  {
    id: 'shield-rate-limit',
    nameFa: 'موتور ضد حملات Brute-Force و توقف نفوذ ربات‌ها (Rate Limiter)',
    descriptionFa: 'محدودسازی نرخ درخواست‌ها به صورت پنجره لغزان و قفل خودکار حساب کاربری پس از ۵ بار تلاش ناموفق',
    status: 'ACTIVE',
    category: 'AUTH'
  },
  {
    id: 'shield-pass-hash',
    nameFa: 'رمزنگاری کلمات عبور با Scrypt نمک‌دار + نشست امضاشده HMAC-SHA256',
    descriptionFa: 'عدم ذخیره رمزهای متنی، مهاجرت خودکار حساب‌ها به الگوریتم مقاوم Scrypt و کنترل دسترسی مبتنی بر نقش (RBAC) در سمت سرور',
    status: 'ENFORCED',
    category: 'CRYPTO'
  },
  {
    id: 'shield-anti-xss',
    nameFa: 'فیلتر عمیق پاکسازی داده‌های ورودی (Anti-XSS & Sanitizer)',
    descriptionFa: 'پاکسازی خودکار تمامی پیام‌های چت، فیلدهای متنی، شرح کالاها و پارامترها از کدهای مخرب اسکریپتی',
    status: 'ACTIVE',
    category: 'INPUT'
  },
  {
    id: 'shield-audit',
    nameFa: 'ثبت وقایع امنیتی و ممیزی سیستم (Security Audit Logging)',
    descriptionFa: 'ثبت غیرقابل تغییر تمامی رویدادهای ورود، خروج، تغییرات دسترسی و تغییرات اساسی در دیتابیس سرور',
    status: 'ACTIVE',
    category: 'AUDIT'
  },
  {
    id: 'shield-fingerprint',
    nameFa: 'پنهان‌سازی مشخصات و ردپای سرور (Anti-Fingerprinting)',
    descriptionFa: 'حذف کامل هدرهای شناسایی سرور (X-Powered-By) جهت جلوگیری از شناسایی معماری سرور توسط اسکنرهای نفوذ',
    status: 'ENFORCED',
    category: 'NETWORK'
  }
];


