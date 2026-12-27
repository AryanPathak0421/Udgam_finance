import { Router } from 'express';
import { translate, languages } from '../controllers/translateController.js';

const router = Router();

const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 300;
const hits = new Map();

export const limiter = (req, res, next) => {
  const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  const now = Date.now();
  let entry = hits.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + WINDOW_MS };
    hits.set(ip, entry);
  }
  entry.count += 1;
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      if (v.resetAt <= now) hits.delete(k);
    }
  }
  if (entry.count > MAX_REQUESTS) {
    res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    return res.status(429).json({ message: 'Too many translation requests. Please try again shortly.' });
  }
  next();
};

router.get('/languages', languages);
router.post('/', limiter, translate);

export default router;
