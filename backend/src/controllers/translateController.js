import crypto from 'crypto';
import mongoose from 'mongoose';
import { TranslationCache } from '../models/TranslationCache.js';

export const LANGUAGES = {
  hi: 'Hindi',
  mr: 'Marathi',
  gu: 'Gujarati',
  bn: 'Bengali',
  ta: 'Tamil',
  te: 'Telugu',
  kn: 'Kannada',
  pa: 'Punjabi',
};

const MAX_TEXTS = 100;
const MAX_LENGTH = 500;
const GOOGLE_URL = 'https://translation.googleapis.com/language/translate/v2';

const memory = new Map();
const MEMORY_LIMIT = 5000;
const CACHE_VERSION = 'udgam_v1';

const OVERRIDES = {
  hi: {
    home: 'होम',
    profile: 'प्रोफ़ाइल',
    notifications: 'सूचनाएँ',
    passbook: 'पासबुक',
    calculator: 'कैलकुलेटर',
    'emi pay': 'ईएमआई भुगतान',
    'apply loan': 'लोन आवेदन',
    'new member': 'नया सदस्य',
    'npa recovery': 'एनपीए रिकवरी',
    'today due': 'आज का बकाया',
    'today collection': 'आज का कलेक्शन',
    attendance: 'उपस्थिति',
    'leave approval': 'छुट्टी स्वीकृति',
    'product booking': 'प्रोडक्ट बुकिंग',
    'civil score': 'सिविल स्कोर',
    holidays: 'छुट्टियाँ',
    complaints: 'शिकायतें',
    login: 'लॉगिन',
    logout: 'लॉगआउट',
    submit: 'सबमिट करें',
    save: 'सेव करें',
    cancel: 'रद्द करें',
    approve: 'स्वीकृत करें',
    reject: 'अस्वीकार करें',
    pending: 'लंबित',
    approved: 'स्वीकृत',
    rejected: 'अस्वीकृत',
    completed: 'पूर्ण',
    refresh: 'रीफ्रेश',
    search: 'खोजें',
    back: 'वापस',
    'view all': 'सभी देखें',
  },
};

export const overrideFor = (lang, text) => OVERRIDES[lang]?.[String(text || '').trim().toLowerCase()];

const keyOf = (lang, text) =>
  crypto.createHash('sha1').update(`${CACHE_VERSION}\u0000${lang}\u0000${text}`).digest('hex');

const PROTECTED =
  /\b(Udgam|UDGAM|EMI|NPA|KYC|OTP|GPS|PIN|UPI|Razorpay|Aadhaar|PAN|GST|IFSC|mPIN|CIBIL|JLG|SHG|MSME|NOC|EL|CL|SL|ZM|RM|AM|BM|SBM|ABM|SCM|CM|WhatsApp)\b/gi;

const ID_LIKE = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{4,}\b/g;

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const keep = (m) => `<span translate="no">${m}</span>`;
export const protect = (text) => escapeHtml(text).replace(PROTECTED, keep).replace(ID_LIKE, keep);
export const unprotect = (html) => String(html).replace(/<\/?span[^>]*>/gi, '');

const remember = (key, value) => {
  if (memory.size >= MEMORY_LIMIT) memory.delete(memory.keys().next().value);
  memory.set(key, value);
};

export const decode = (s) =>
  String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const getApiKey = () => process.env.GOOGLE_TRANSLATE_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';

const askGoogle = async (texts, lang) => {
  const apiKey = getApiKey();
  const res = await fetch(GOOGLE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      q: texts.map(protect),
      source: 'en',
      target: lang,
      format: 'html',
    }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Google Translate HTTP ${res.status}`);
  }
  return (data?.data?.translations || []).map((t) => decode(unprotect(t.translatedText)));
};

export async function translate(req, res) {
  try {
    const { texts, target } = req.body || {};
    if (!LANGUAGES[target]) return res.status(400).json({ message: 'Unsupported language.' });
    if (!Array.isArray(texts) || texts.length === 0) {
      return res.status(400).json({ message: 'texts must be a non-empty array.' });
    }
    if (texts.length > MAX_TEXTS) {
      return res.status(400).json({ message: `At most ${MAX_TEXTS} texts per request.` });
    }

    const clean = texts.map((t) => (typeof t === 'string' ? t.trim() : ''));
    if (clean.some((t) => t.length > MAX_LENGTH)) {
      return res.status(400).json({ message: `Each text must be ${MAX_LENGTH} characters or fewer.` });
    }

    const out = new Array(clean.length).fill(null);
    const missing = new Map();
    const unseen = [];

    clean.forEach((t, i) => {
      if (!t) {
        out[i] = '';
        return;
      }
      const fixed = overrideFor(target, t);
      if (fixed) {
        out[i] = fixed;
        return;
      }
      const hit = memory.get(keyOf(target, t));
      if (hit !== undefined) {
        out[i] = hit;
        return;
      }
      if (!missing.has(t)) {
        missing.set(t, []);
        unseen.push(t);
      }
      missing.get(t).push(i);
    });

    if (unseen.length && mongoose.connection.readyState === 1) {
      const stored = await TranslationCache.find({ key: { $in: unseen.map((t) => keyOf(target, t)) } })
        .select('key text')
        .lean();
      const byKey = new Map(stored.map((s) => [s.key, s.text]));
      for (const t of [...unseen]) {
        const v = byKey.get(keyOf(target, t));
        if (v !== undefined) {
          remember(keyOf(target, t), v);
          missing.get(t).forEach((i) => {
            out[i] = v;
          });
          missing.delete(t);
        }
      }
    }

    const toAsk = [...missing.keys()];
    if (toAsk.length) {
      if (!getApiKey()) {
        return res.status(503).json({ message: 'Translation is not configured.' });
      }
      let translated;
      try {
        translated = await askGoogle(toAsk, target);
      } catch (err) {
        console.warn('[translate] Google request failed:', err.message);
        return res.status(502).json({ message: 'Translation is unavailable right now.' });
      }
      if (translated.length !== toAsk.length) {
        return res.status(502).json({ message: 'Translation is unavailable right now.' });
      }

      const docs = [];
      toAsk.forEach((t, n) => {
        const v = translated[n] || t;
        remember(keyOf(target, t), v);
        missing.get(t).forEach((i) => {
          out[i] = v;
        });
        docs.push({
          updateOne: {
            filter: { key: keyOf(target, t) },
            update: { $setOnInsert: { key: keyOf(target, t), lang: target, source: t, text: v } },
            upsert: true,
          },
        });
      });
      if (mongoose.connection.readyState === 1) {
        try {
          await TranslationCache.bulkWrite(docs, { ordered: false });
        } catch {
          /* cache write failure is non-fatal */
        }
      }
    }

    res.json({ target, translations: out });
  } catch (err) {
    console.error('[translate]', err.message);
    res.status(500).json({ message: 'Translation failed.' });
  }
}

export function languages(_req, res) {
  res.json({ languages: Object.entries(LANGUAGES).map(([code, name]) => ({ code, name })) });
}
