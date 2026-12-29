/**
 * What Atlead does by itself, for the week page and the Automations page:
 *  - which automations are on (each switch is a setting that already runs the feature),
 *  - what they did this month, counted from the saved messages and comments,
 *  - who went quiet and can still be written to, and sending those follow-ups on request.
 */
const storageService = require('./storageService');
const businessHours = require('./businessHours');
const followUpService = require('./followUpService');

const HOUR = 3600 * 1000;
const WINDOW = 24 * HOUR;          // Meta and WhatsApp: free messages only within 24h of the customer's last one
const QUIET_AFTER_HOURS = 6;       // someone silent for less than this is not "quiet" yet
const MAX_BY_HAND = 10;            // one press never writes to more people than this
const GAP_MS = 20 * 1000;          // pause between two messages, to protect the WhatsApp number
const MINUTES_SAVED = 3;           // rough time a person spends on one of these tasks
const DONE_KEY = 'follow_ups_by_hand';

const dayKey = (iso) => businessHours.localParts(new Date(iso)).dateKey;
const isReal = (item) => !String(item.channel).startsWith('simulator') && !String(item.conversation_id || item.id || '').startsWith('conv_demo_');
const wasSent = (m) => !['failed', 'simulated'].includes(m.delivery_status);
const byHand = (c) => ['human_reply', 'manual'].includes(c.pause_reason);

class AutopilotService {
  constructor() {
    this.sending = [];   // [{ id, name }] still to be written to
    this.failed = [];    // names from the last press that did not get a message
  }

  // ---------------- Switches
  switches() {
    const s = storageService.getSettings();
    const telegram = require('./telegramService');
    const meta = s.meta || {};
    return {
      reply: s.bot?.auto_reply !== false,
      comments: !meta.comments_paused && (meta.auto_reply_comments !== false || meta.auto_dm_on_interest !== false),
      quiet: followUpService.getConfig().enabled,
      handoff: telegram.isConfigured() && telegram.getConfig().notifyHandoffs,
      booking: require('./calendarService').isActive()
    };
  }

  set(key, on) {
    const save = (patch) => storageService.updateSettings(patch);
    const s = storageService.getSettings();
    if (key === 'reply') save({ bot: { auto_reply: on } });
    else if (key === 'quiet') save({ follow_up: { enabled: on } });
    else if (key === 'comments') {
      const bothOff = s.meta?.auto_reply_comments === false && s.meta?.auto_dm_on_interest === false;
      save({ meta: { comments_paused: !on, ...(on && bothOff ? { auto_reply_comments: true, auto_dm_on_interest: true } : {}) } });
    } else if (key === 'handoff') {
      if (on && !require('./telegramService').isConfigured()) throw new Error('اربط بوت تليجرام من الإعدادات أولاً.');
      save({ telegram: { notify_handoffs: on } });
    } else if (key === 'booking') {
      const before = s.calendar?.enabled;
      save({ calendar: { enabled: on } });
      if (on && !require('./calendarService').isActive()) {
        save({ calendar: { enabled: !!before } });
        throw new Error('اربط تقويم Google من الإعدادات أولاً.');
      }
    } else return null;
    return this.switches();
  }

  // ---------------- What was done
  /** Everything the automations did, newest first: { kind, at, name, seconds? } */
  events() {
    const out = [];
    let cameBack = [];
    for (const c of storageService.getConversations().filter(isReal)) {
      const msgs = c.messages || [];
      const name = c.customer_name || 'عميل محتمل';
      msgs.forEach((m, i) => {
        if (m.sender !== 'bot' || !wasSent(m)) return;
        if (m.is_follow_up) {
          out.push({ kind: 'quiet', at: m.created_at, name, conv: c.id });
          if (msgs[i + 1]?.sender === 'customer') cameBack.push({ at: m.created_at, conv: c.id });
        } else if (msgs[i - 1]?.sender === 'customer') {
          const seconds = Math.max(1, Math.round((Date.parse(m.created_at) - Date.parse(msgs[i - 1].created_at)) / 1000));
          out.push({ kind: 'reply', at: m.created_at, name, conv: c.id, seconds });
        }
      });
      if (c.handoff_at && !byHand(c)) out.push({ kind: 'handoff', at: c.handoff_at, name, conv: c.id });
      if (c.appointment_at) out.push({ kind: 'booking', at: c.appointment_booked_at || null, name, conv: c.id, meeting: c.appointment_at });
    }
    for (const c of storageService.getComments()) {
      if (!c.simulated && c.dm_triggered && c.dm_delivery_status === 'sent') out.push({ kind: 'comments', at: c.dm_sent_at || c.processed_at || c.created_at, name: c.user_name || 'متابع', conv: `comment_${c.comment_id}` });
    }
    return { events: out, cameBack };
  }

  describe(e) {
    const when = e.meeting && require('./calendarService');
    const time = e.seconds < 90 ? [`${e.seconds} seconds`, `${e.seconds} ثانية`] : [`${Math.round(e.seconds / 60)} minutes`, `${Math.round(e.seconds / 60)} دقيقة`];
    const [title, detail] = {
      reply: [[`Reply to ${e.name}`, `رد على ${e.name}`], [`Answered in ${time[0]}`, `انردّ خلال ${time[1]}`]],
      comments: [[`Comment from ${e.name}`, `تعليق من ${e.name}`], ['Details sent in private', 'التفاصيل انبعتت على الخاص']],
      quiet: [[`Follow-up to ${e.name}`, `متابعة ${e.name}`], ['Sent', 'انبعتت']],
      handoff: [[`${e.name} is ready for you`, `${e.name} جاهز يحكي معك`], ['Handed over by the bot', 'حوّله البوت إلك']],
      booking: [[`Meeting with ${e.name}`, `اجتماع مع ${e.name}`], when ? [when.label(new Date(e.meeting), 'en'), when.label(new Date(e.meeting), 'ar')] : ['', '']]
    }[e.kind];
    return { title, detail, at: e.at };
  }

  // ---------------- Customers who went quiet
  quiet(now = Date.now()) {
    const waiting = new Set(this.sending.map(s => s.id));
    return followUpService.findCandidates(now, { minHours: QUIET_AFTER_HOURS }).map(({ conv, lastCustomer }) => ({
      conversation_id: conv.id,
      name: conv.customer_name || 'عميل محتمل',
      due_at: new Date(Date.parse(lastCustomer.created_at) + WINDOW).toISOString(),
      sending: waiting.has(conv.id)
    })).slice(0, MAX_BY_HAND);
  }

  /** The owner pressed the button: write to exactly these customers, one after the other. */
  followUp(ids, getAdapter, { gapMs = GAP_MS } = {}) {
    if (this.sending.length) throw new Error('في رسائل عم تنبعت هلا. استنى شوي.');
    const allowed = this.quiet().filter(q => (ids || []).includes(q.conversation_id));
    if (!allowed.length) throw new Error('ما في عملاء ممكن نبعتلهم هلا.');
    this.sending = allowed.map(q => ({ id: q.conversation_id, name: q.name }));
    this.failed = [];
    const run = async () => {
      while (this.sending.length) {
        const { id, name } = this.sending[0];
        let res = { sent: 0 };
        try { res = await followUpService.sendTo(id, getAdapter, { minHours: QUIET_AFTER_HOURS }); } catch (err) { console.error('[Autopilot] follow-up error:', err.message); }
        if (res.sent) {
          const done = [...this.doneToday(), { conversation_id: id, name, text: res.text, sent_at: new Date().toISOString() }];
          storageService.setState(DONE_KEY, done);
        } else this.failed.push(name);
        this.sending.shift();
        if (res.sent && this.sending.length) await new Promise(r => setTimeout(r, gapMs));
      }
    };
    this.running = run().catch(err => { console.error('[Autopilot]', err.message); this.sending = []; });
    return allowed.length;
  }

  doneToday() {
    const today = businessHours.localParts().dateKey;
    return (storageService.getState(DONE_KEY, []) || []).filter(d => dayKey(d.sent_at) === today);
  }

  // ---------------- All of it, for the dashboard
  overview() {
    const thisMonth = businessHours.localParts().dateKey.slice(0, 7);
    const inMonth = (e) => { const at = e.at || e.meeting; return !!at && dayKey(at).startsWith(thisMonth); };
    const { events, cameBack } = this.events();
    const month = { reply: 0, comments: 0, quiet: 0, handoff: 0, booking: 0 };
    const mine = events.filter(inMonth);
    for (const e of mine) month[e.kind]++;
    const speeds = mine.filter(e => e.kind === 'reply').map(e => e.seconds).sort((a, b) => a - b);

    // One line per customer and kind, so a long chat does not fill the list.
    const seen = new Set();
    const feed = events.filter(e => e.at).sort((a, b) => b.at.localeCompare(a.at)).filter((e) => {
      const key = `${e.kind}:${e.conv}`;
      return !seen.has(key) && seen.add(key);
    }).slice(0, 8).map(e => this.describe(e));

    const s = storageService.getSettings();
    const owner = String(s.handoff?.representative_name || '').trim();
    return {
      on: this.switches(),
      month,
      totals: {
        done: mine.length,
        hours: Math.round(mine.length * MINUTES_SAVED / 60),
        back: new Set(cameBack.filter(inMonth).map(b => b.conv)).size,
        seconds: speeds.length ? speeds[Math.floor(speeds.length / 2)] : null
      },
      feed,
      quiet: this.quiet(),
      sending: this.sending,
      failed: this.failed,
      done: this.doneToday(),
      posts: require('./marketingService').listPlans().filter(p => p.status === 'scheduled' && p.scheduled_at)
        .map(p => ({ title: p.topic?.title || 'منشور', at: p.scheduled_at })),
      ...(owner ? { owner: [owner, owner] } : {})
    };
  }
}

module.exports = new AutopilotService();
