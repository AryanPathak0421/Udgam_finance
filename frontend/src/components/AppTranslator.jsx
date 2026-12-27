import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { getLanguage, LANGUAGE_EVENT } from '../lib/language.js';

const SKIP_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE', 'SVG', 'CANVAS', 'IFRAME',
]);
const SKIP_SELECTOR = "[data-no-translate],.notranslate,[translate='no'],.razorpay-container";
const API_BASE = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');
const CHUNK = 80;
const RETRY_MS = 60000;
const CACHE_PREFIX = 'udgam_tx1_';
const CACHE_LIMIT = 3000;
const INDIAN_SCRIPT = /[\u0900-\u0D7F]/;

const NUMBER = /\d+/g;
const withoutNumbers = (text) => {
  const nums = text.match(NUMBER) || [];
  if (!nums.length) return { key: text, nums };
  if (nums.length === 1) return { key: text.replace(NUMBER, '7'), nums };
  let i = 0;
  return { key: text.replace(NUMBER, () => String(71 + i++)), nums };
};

const withNumbers = (translated, nums) => {
  if (!nums.length) return translated;
  const marks = nums.length === 1 ? ['7'] : nums.map((_, i) => String(71 + i));
  const found = translated.match(NUMBER) || [];
  if ([...found].sort().join() !== [...marks].sort().join()) return null;
  return translated.replace(NUMBER, (m) => nums[marks.indexOf(m)]);
};

const translatable = (raw) => {
  const t = raw.trim();
  if (t.length < 2 || t.length > 300) return false;
  if (!/[A-Za-z]{2,}/.test(t)) return false;
  if (/^(https?:\/\/|www\.)/i.test(t) || /^\S+@\S+\.\S+$/.test(t)) return false;
  if (INDIAN_SCRIPT.test(t)) return false;
  if (!/\s/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t)) return false;
  return true;
};

const loadCache = (lang) => {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(CACHE_PREFIX + lang) || '{}')));
  } catch {
    return new Map();
  }
};

const saveCache = (lang, map) => {
  try {
    const entries = [...map.entries()].slice(-CACHE_LIMIT);
    localStorage.setItem(CACHE_PREFIX + lang, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* ignore storage error */
  }
};

export default function AppTranslator() {
  const { pathname } = useLocation();
  const translated = /^\/(employee|supervisor|member)/.test(pathname);

  useEffect(() => {
    if (!translated) return undefined;
    const lang = getLanguage(pathname);
    if (lang === 'en') {
      const onPick = () => window.location.reload();
      window.addEventListener(LANGUAGE_EVENT, onPick);
      return () => window.removeEventListener(LANGUAGE_EVENT, onPick);
    }

    const cache = loadCache(lang);
    const seen = new WeakMap();
    const attrSeen = new WeakMap();
    let timer = null;
    let retryTimer = null;
    let pausedUntil = 0;
    let running = false;
    let again = false;
    let cancelled = false;

    const skipped = (el) => !el || SKIP_TAGS.has(el.tagName) || !!el.closest(SKIP_SELECTOR);

    const collect = () => {
      const jobs = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (skipped(node.parentElement)) continue;
        let rec = seen.get(node);
        if (rec && node.data === rec.shown) continue;
        if (!translatable(node.data)) {
          seen.delete(node);
          continue;
        }
        rec = { orig: node.data, shown: null };
        seen.set(node, rec);
        const n = node;
        const r = rec;
        const { key, nums } = withoutNumbers(r.orig.trim());
        jobs.push({
          orig: key,
          nums,
          lead: r.orig.match(/^\s*/)[0],
          trail: r.orig.match(/\s*$/)[0],
          apply: (t) => {
            r.shown = t;
            n.data = t;
          },
        });
      }

      document.querySelectorAll('[placeholder]').forEach((el) => {
        if (el.closest(SKIP_SELECTOR)) return;
        const cur = el.getAttribute('placeholder') || '';
        const prev = attrSeen.get(el);
        if (prev && cur === prev.shown) return;
        if (!translatable(cur)) return;
        const r = { orig: cur, shown: null };
        attrSeen.set(el, r);
        const { key, nums } = withoutNumbers(cur.trim());
        jobs.push({
          orig: key,
          nums,
          lead: '',
          trail: '',
          apply: (t) => {
            r.shown = t;
            el.setAttribute('placeholder', t);
          },
        });
      });

      return jobs;
    };

    const run = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          const jobs = collect();
          if (!jobs.length) break;

          const need = [...new Set(jobs.filter((j) => !cache.has(j.orig)).map((j) => j.orig))];
          for (let i = 0; i < need.length && !cancelled && Date.now() >= pausedUntil; i += CHUNK) {
            const part = need.slice(i, i + CHUNK);
            try {
              const res = await fetch(`${API_BASE}/translate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ texts: part, target: lang }),
              });
              if (!res.ok) throw new Error(`HTTP ${res.status}`);
              const data = await res.json();
              part.forEach((t, k) => cache.set(t, data.translations?.[k] || t));
            } catch {
              pausedUntil = Date.now() + RETRY_MS;
              clearTimeout(retryTimer);
              if (!cancelled) retryTimer = setTimeout(schedule, RETRY_MS);
            }
          }
          if (cancelled) break;
          saveCache(lang, cache);
          jobs.forEach((j) => {
            const t = cache.get(j.orig);
            const out = t ? withNumbers(t, j.nums) : null;
            if (out) j.apply(`${j.lead}${out}${j.trail}`);
          });
        } while (again && !cancelled);
      } finally {
        running = false;
      }
    };

    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(run, 200);
    };

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['placeholder'],
    });
    const onPick = () => window.location.reload();
    window.addEventListener(LANGUAGE_EVENT, onPick);
    schedule();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      observer.disconnect();
      window.removeEventListener(LANGUAGE_EVENT, onPick);
    };
  }, [translated, pathname]);

  return null;
}
