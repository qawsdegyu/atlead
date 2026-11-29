const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const formService = require('../services/formService');

const hits = new Map();
function rateLimit(req, res, { bucket, limit, windowMs }) {
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const recent = (hits.get(key) || []).filter(at => now - at < windowMs);
  if (recent.length >= limit) return res.status(429).json({ ok: false, error: 'too_many_requests' });
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) {
    for (const [k, values] of hits) if (!values.some(at => now - at < windowMs)) hits.delete(k);
  }
  return true;
}

function tokenFrom(req) {
  const raw = String(req.get('x-form-session') || '');
  return raw.length <= 2048 ? raw : '';
}

router.get('/:slug', (req, res) => {
  const form = formService.get(req.params.slug);
  if (!form) return res.status(404).json({ ok: false, error: 'form_not_found' });
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, form: formService.publicForm(form) });
});

router.post('/:slug/submit', (req, res) => {
  if (rateLimit(req, res, { bucket: 'submit', limit: 10, windowMs: 60 * 60 * 1000 }) !== true) return;
  const size = Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
  if (size > 20000) return res.status(413).json({ ok: false, error: 'too_large' });
  if (req.body?.company_website) return res.status(400).json({ ok: false, error: 'invalid_submission' });
  Promise.resolve(formService.submit(req.params.slug, req.body || {})).then(out => {
    if (!out.ok) return res.status(out.status || 400).json(out);
    res.set('Cache-Control', 'no-store');
    return res.json(out);
  }).catch(err => {
    console.error('[Forms] submit failed:', err.message);
    res.status(500).json({ ok: false, error: 'submission_failed' });
  });
});

router.get('/:slug/session', async (req, res) => {
  const token = tokenFrom(req);
  try {
    const messages = await formService.session(req.params.slug, token);
    if (!messages) return res.status(401).json({ ok: false, error: 'invalid_session' });
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, messages });
  } catch (err) {
    console.error('[Forms] session restore failed:', err.message);
    return res.status(err.message === 'DATABASE_READ_FAILED' ? 503 : 500).json({ ok: false, error: 'session_unavailable' });
  }
});

router.post('/:slug/chat', (req, res) => {
  if (rateLimit(req, res, { bucket: 'chat', limit: 60, windowMs: 10 * 60 * 1000 }) !== true) return;
  const token = tokenFrom(req);
  if (!token || !crypto.createHash('sha256').update(token).digest('hex')) return res.status(401).json({ ok: false, error: 'invalid_session' });
  Promise.resolve(formService.chat(req.params.slug, token, req.body?.text)).then(out => {
    if (!out.ok) return res.status(out.status || 400).json(out);
    res.set('Cache-Control', 'no-store');
    return res.json(out);
  }).catch(err => {
    console.error('[Forms] chat failed:', err.message);
    res.status(500).json({ ok: false, error: 'chat_failed' });
  });
});

module.exports = router;
