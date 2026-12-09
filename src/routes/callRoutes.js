// Public routes for the customer's AI voice call. Access = the private, unguessable link token.
const express = require('express');
const path = require('path');
const callService = require('../services/callService');

const page = express.Router();
const api = express.Router();
const TOKEN = /^[A-Za-z0-9_-]{20,40}$/;

const guard = (req, res, next) => (TOKEN.test(req.params.token) ? next() : res.status(404).json({ ok: false, error: 'not_found' }));

page.get('/:token', (req, res) => {
  if (!TOKEN.test(req.params.token)) return res.status(404).send('Not found');
  res.set('Cache-Control', 'no-store');
  res.set('Permissions-Policy', 'microphone=(self)');
  res.sendFile(path.join(__dirname, '..', 'views', 'call.html'), { dotfiles: 'allow' });
});

api.get('/:token', guard, (req, res) => res.json(callService.publicInfo(req.params.token)));

api.post('/:token/start', guard, async (req, res) => {
  try {
    res.json({ ok: true, ...(await callService.startRealtime(req.params.token)) });
  } catch (e) {
    res.status(e.code === 'openai' ? 502 : 400).json({ ok: false, error: e.code || 'failed' });
  }
});

async function attachAudio(say, wantAudio) {
  if (!wantAudio || !say) return {};
  const audio = await Promise.race([
    callService.synthesizeSpeech(say, callService.getConfig().voice).catch(() => null),
    new Promise(r => setTimeout(() => r(null), 7000))
  ]);
  if (!audio?.buffer) return {};
  return { audio_base64: audio.buffer.toString('base64'), audio_mime: audio.contentType || 'audio/wav' };
}

// Browser-voice calls: one conversation turn (customer words in, assistant sentence out).
api.post('/:token/turn', guard, async (req, res) => {
  try {
    const r = await callService.turn(req.params.token, String(req.body?.text || ''), req.body?.speech_review || null);
    const extra = await attachAudio(r.say, req.body?.with_audio === true);
    res.json({ ok: true, say: r.say, end: r.end, ...extra }); // tool details stay on the server
  } catch (e) {
    console.warn('[Call] turn failed:', e.message);
    res.status(['not_found', 'expired', 'completed'].includes(e.code) ? 400 : 502).json({ ok: false, error: e.code || 'failed' });
  }
});

// Universal audio voice turn (PCM WAV base64 -> AI transcription -> assistant reply)
api.post('/:token/voice', guard, async (req, res) => {
  try {
    const r = await callService.voiceTurn(req.params.token, req.body?.audio_base64, req.body?.mime_type, req.body?.speech_review || null);
    const extra = await attachAudio(r.say, req.body?.with_audio === true);
    res.json({ ok: true, empty: !!r.empty, transcript: r.transcript || '', say: r.say, end: !!r.end, ...extra });
  } catch (e) {
    console.warn('[Call] voice turn failed:', e.message);
    res.status(['not_found', 'expired', 'completed', 'empty_audio', 'invalid_audio'].includes(e.code) ? 400 : 502).json({ ok: false, error: e.code || 'failed' });
  }
});

// Studio-quality voice synthesis (TTS) for the call
api.post('/:token/tts', guard, async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'empty_text' });
    const cfg = callService.getConfig();
    const audio = await callService.synthesizeSpeech(text, cfg.voice);
    if (!audio) return res.status(501).json({ ok: false, error: 'tts_not_available' });
    res.set('Content-Type', audio.contentType || 'audio/mpeg');
    res.send(audio.buffer || audio);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

api.post('/:token/transcript', guard, (req, res) => {
  const s = callService.addTranscript(req.params.token, req.body?.lines);
  res.json({ ok: !!s });
});

api.post('/:token/tool', guard, async (req, res) => {
  try {
    res.json({ ok: true, result: await callService.tool(req.params.token, String(req.body?.name || ''), req.body?.args || {}) });
  } catch (e) {
    res.json({ ok: true, result: { error: e.message } });
  }
});

// sendBeacon posts text/plain, so read the body either way.
api.post('/:token/end', guard, express.text({ type: '*/*', limit: '2mb' }), (req, res) => {
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  if (body?.lines) callService.addTranscript(req.params.token, body.lines);
  callService.finish(req.params.token, { reason: body?.reason || 'ended' }).catch(e => console.error('[Call] finish:', e.message));
  res.json({ ok: true });
});

module.exports = { page, api };
