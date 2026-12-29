/**
 * Home (the day, the week, the money) and Automations (what Atlead does by itself).
 * Loaded before dashboard.js, which draws Home and calls renderDay().
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = escapeHtml;
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const icon = (name) => `<i class="${name}" aria-hidden="true"></i>`;

  // Everything the server knows about the automations: what is on, what was done, what is due.
  let pilot = { on: {}, month: {}, feed: [], quiet: [], posts: [], totals: {} };
  let sending = false;
  let again = null;
  // Amounts owed are not kept by the server yet: without them, the page and its links stay hidden.
  const owes = () => Array.isArray(pilot.dues);
  let openKey = null;
  let filter = 'all';

  function badge(id, value) {
    $(id).textContent = value || '';
    $(id).style.display = value ? '' : 'none';
  }

  function tellFailed() {
    if (pilot.sending?.length || !pilot.failed?.length) return;
    showToast(esc(tr(`Not sent to: ${pilot.failed.join(', ')}`, `ما انبعتت لـ: ${pilot.failed.join('، ')}`)), 'error');
  }

  async function loadPilot() {
    const data = await fetch('/api/autopilot').then(r => r.json()).catch(() => null);
    if (data?.success) pilot = data;
    const on = Object.values(pilot.on).filter(Boolean).length;
    badge('nav-auto-count', on && tr(`${on} on`, `${on} شغّال`));
    badge('nav-owed-count', pilot.dues?.length);
    document.querySelectorAll('[data-tab="owed"], [data-more="owed"]').forEach(el => { el.hidden = !owes(); });
    if (pilot.sending?.length) {
      clearTimeout(again);
      again = setTimeout(async () => {
        await loadPilot();
        redraw();
        tellFailed();
      }, 3000);
    }
    const owner = tr(...(pilot.owner || ['Atlead', 'أتليد']));
    $('owner-name').textContent = owner;
    $('owner-initials').textContent = getInitials(owner);
  }

  // ready: runs today. build: needs new code. paid: new code and a paid service.
  const automations = () => [
    { key: 'reply', state: 'ready', icon: 'fa-regular fa-comment', name: tr('Answer every message', 'الرد على كل رسالة'),
      text: tr('WhatsApp, Instagram and Messenger get an answer from your own files, day and night.', 'واتساب وإنستغرام وماسنجر بيوصلهم رد من ملفاتك، ليل ونهار.'),
      unit: tr('messages answered', 'رسالة انرد عليها'),
      who: 'Rana', steps: [
        ['fa-regular fa-comment', tr('A customer writes', 'عميل بيبعت رسالة'), tr('11:48 pm, you are asleep', '11:48 بالليل، وأنت نايم'), [['in', tr('Hi, do you manage ads for clinics?', 'مرحبا، بتديروا إعلانات للعيادات؟')]]],
        ['fa-solid fa-book-open', tr('The bot looks in your files', 'البوت بيدوّر بملفاتك'), tr('It does not invent answers', 'ما بيخترع أجوبة')],
        ['fa-solid fa-paper-plane', tr('It answers', 'بيرد على العميل'), tr('In a few seconds', 'خلال ثواني'), [['out', tr('Hi Rana! Yes, we do. What would help you most: more bookings, or a faster reply to patients?', 'أهلين رنا! أكيد. شو أكثر إشي بيفيدك: حجوزات أكثر، ولا رد أسرع على المرضى؟')], ['in', tr('More bookings', 'حجوزات أكثر')]]]],
      branch: [[tr('Still asking', 'لسا بيسأل'), 'fa-regular fa-comments', tr('The bot keeps talking', 'البوت بيكمّل معه')], [tr('Ready to buy', 'جاهز يشتري'), 'fa-solid fa-bell', tr('You are called in', 'بيناديك')]] },
    { key: 'comments', state: 'ready', icon: 'fa-regular fa-comment-dots', name: tr('Comment on a reel? Message them', 'علّق على الريل؟ راسله'),
      text: tr('Answers the comment, then sends the details in a private message.', 'بيرد على التعليق، وبعدها بيبعت التفاصيل على الخاص.'),
      unit: tr('comments turned into chats', 'تعليق صار محادثة'),
      who: 'Hala', steps: [
        ['fa-regular fa-comment-dots', tr('Hala comments "price?"', 'هالة علّقت "السعر؟"'), tr('Under your latest reel', 'تحت آخر ريل إلك')],
        ['fa-solid fa-reply', tr('The comment gets a reply', 'التعليق بينرد عليه'), tr('Everyone can see you answer', 'الكل بيشوف إنك بترد')],
        ['fa-solid fa-paper-plane', tr('A private message follows', 'بتوصلها رسالة خاصة'), tr('One message, as Meta allows', 'رسالة وحدة، حسب ما بتسمح Meta'), [['out', tr('Hi Hala, thanks for your comment! Shall I send you what the offer includes?', 'أهلين هالة، شكراً على تعليقك! أبعتلك شو بيشمل العرض؟')], ['in', tr('Yes please', 'آه لو سمحت')]]]],
      branch: [[tr('She replies', 'ردّت'), 'fa-regular fa-comments', tr('The chat starts', 'المحادثة بتبدأ')], [tr('No reply', 'ما ردّت'), 'fa-solid fa-hand', tr('It stops there', 'بيوقف هون')]] },
    { key: 'quiet', state: 'ready', icon: 'fa-solid fa-rotate-right', name: tr('Went quiet? Follow up', 'سكت العميل؟ تابعه'),
      text: tr('One friendly message before the 24 hours Meta allows run out.', 'رسالة لطيفة وحدة قبل ما تخلص الـ24 ساعة اللي بتسمح فيها Meta.'),
      unit: tr('customers followed up', 'عميل تمت متابعته'),
      who: 'Karam', steps: [
        ['fa-regular fa-clock', tr('Karam stops answering', 'كرم وقف يرد'), tr('He was 60% likely to buy', 'احتمال شرائه كان 60%'), [['out', tr('The sales system is free with the package. Would you like the details?', 'نظام المبيعات مجاني مع الباقة. بتحب أبعتلك التفاصيل؟')]]],
        ['fa-solid fa-hourglass-half', tr('Atlead waits 20 hours', 'أتليد بيستنى 20 ساعة'), tr('And only writes in working hours', 'وبيبعت بوقت الدوام بس')],
        ['fa-solid fa-paper-plane', tr('It follows up once', 'بيتابعه مرة وحدة'), tr('About what he asked for', 'عن الموضوع اللي سأل عنه'), [['out', tr('Hi Karam, still thinking about it? Happy to answer anything before you decide.', 'أهلين كرم، لسا بتفكر بالموضوع؟ إذا في أي سؤال قبل ما تقرر أنا موجود.')], ['in', tr('Yes! Can we talk tomorrow?', 'آه! بنقدر نحكي بكرا؟')]]]],
      branch: [[tr('He replies', 'رد'), 'fa-regular fa-comments', tr('The bot carries on', 'البوت بيكمّل')], [tr('Silence', 'ما رد'), 'fa-solid fa-hand', tr('No more messages', 'ما في رسائل زيادة')]] },
    { key: 'handoff', state: 'ready', icon: 'fa-regular fa-bell', name: tr('Ready to buy? Call you in', 'جاهز يشتري؟ بناديك'),
      text: tr('Sends you a Telegram alert with a summary, so you start from the end.', 'بيبعتلك تنبيه على تليجرام مع ملخص، فبتبلّش من الآخر.'),
      unit: tr('ready customers handed to you', 'عميل جاهز وصلك'),
      who: 'Layan', steps: [
        ['fa-regular fa-comment', tr('Layan asks how to start', 'ليان سألت كيف تبلّش'), tr('She agreed on the package', 'وافقت على الباقة'), [['in', tr('Great, how do we start?', 'ممتاز، كيف بنبلّش؟')]]],
        ['fa-regular fa-file-lines', tr('Atlead writes the summary', 'أتليد بيكتب الملخص'), tr('Need, budget, what was said', 'شو بدها، ميزانيتها، وشو انحكى')],
        ['fa-regular fa-bell', tr('You get the alert', 'بيوصلك التنبيه'), tr('On Telegram, right away', 'على تليجرام، فوراً'), [['out', tr('Eng. Mohannad will continue with you and give you all the details.', 'المهندس مهند رح يكمّل معك ويزودك بكل التفاصيل.')]]]],
      branch: [[tr('You reply', 'رديت'), 'fa-solid fa-user', tr('The bot steps aside', 'البوت بيوقف')], [tr('You are busy', 'مشغول'), 'fa-regular fa-comments', tr('It stays on your list', 'بتضل بقائمتك')]] },
    { key: 'booking', state: 'ready', icon: 'fa-regular fa-calendar', name: tr('Book the meeting', 'حجز الاجتماع'),
      text: tr('Offers two free times from your calendar and books the one they choose.', 'بيعرض وقتين فاضيين من تقويمك وبيحجز اللي بيختاره العميل.'),
      unit: tr('meetings booked', 'اجتماع انحجز'),
      who: 'Sami', steps: [
        ['fa-regular fa-comment', tr('Sami asks to meet', 'سامي طلب اجتماع'), tr('On WhatsApp', 'على واتساب'), [['in', tr('Can we meet this week?', 'بنقدر نجتمع هالأسبوع؟')]]],
        ['fa-regular fa-calendar', tr('Your calendar is checked', 'بيشوف تقويمك'), tr('Only free times', 'الأوقات الفاضية بس')],
        ['fa-solid fa-paper-plane', tr('Two times are offered', 'بيعرض وقتين'), tr('With Eng. Mohannad', 'مع المهندس مهند'), [['out', tr('Sunday 11:00 or Monday 2:00, which suits you?', 'الأحد 11:00 أو الإثنين 2:00، أي وقت بيناسبك؟')], ['in', tr('Sunday 11', 'الأحد 11')]]]],
      branch: [[tr('He picks one', 'اختار وقت'), 'fa-regular fa-calendar-check', tr('Booked, with a link', 'انحجز، مع الرابط')], [tr('Neither works', 'ما ناسبه'), 'fa-solid fa-bell', tr('You choose with him', 'بتختاروا سوا')]] },
    { key: 'remind', state: 'build', icon: 'fa-regular fa-clock', name: tr('Remind them before the meeting', 'ذكّرهم قبل الاجتماع'),
      text: tr('A message the day before and an hour before, so fewer people forget.', 'رسالة قبل بيوم وقبل بساعة، عشان ما حدا ينسى.'),
      needs: tr('New code. If the customer wrote more than a day ago, it also needs the official WhatsApp number.', 'كود جديد. وإذا العميل آخر مرة كتب قبل أكثر من يوم، بدّه رقم واتساب رسمي.'),
      who: 'Sami', steps: [
        ['fa-regular fa-calendar', tr('A meeting is tomorrow', 'في اجتماع بكرا'), tr('Sunday, 11:00', 'الأحد 11:00')],
        ['fa-solid fa-paper-plane', tr('Sami gets a reminder', 'سامي بيوصله تذكير'), tr('The day before', 'قبل بيوم'), [['out', tr('Hi Sami, a reminder of your meeting with Eng. Mohannad tomorrow at 11:00. Does it still suit you?', 'أهلين سامي، تذكير باجتماعك مع المهندس مهند بكرا الساعة 11:00. لسا بيناسبك؟')], ['in', tr('Yes, see you', 'آه، بشوفكم')]]],
        ['fa-solid fa-check', tr('His answer is read', 'بيقرأ جوابه'), tr('Coming, or moving it?', 'جاي ولا بدّه يغيّر؟')]],
      branch: [[tr('Coming', 'جاي'), 'fa-regular fa-calendar-check', tr('Link an hour before', 'الرابط قبل بساعة')], [tr('Not now', 'مش هلا'), 'fa-regular fa-calendar', tr('Two new times', 'وقتين جداد')]] },
    { key: 'chase', state: 'paid', icon: 'fa-regular fa-credit-card', name: tr('Chase late payments', 'تذكير بالدفعات المتأخرة'),
      text: tr('A polite reminder on the due day, then 3 and 7 days later.', 'تذكير مهذّب يوم الاستحقاق، وبعد 3 و7 أيام.'),
      needs: tr('New code and the official WhatsApp number. Meta charges a small fee for each reminder.', 'كود جديد ورقم واتساب رسمي. Meta بتاخذ مبلغ بسيط على كل تذكير.'),
      who: 'Masar', steps: [
        ['fa-regular fa-credit-card', tr('A payment is due', 'دفعة صار وقتها'), tr('100 JOD, monthly package', '100 د.أ، الباقة الشهرية')],
        ['fa-solid fa-paper-plane', tr('A reminder goes out', 'بينبعت تذكير'), tr('From a message Meta approved', 'من رسالة موافقة عليها Meta'), [['out', tr('Hello, the 100 JOD payment for this month is due today. Thank you!', 'مرحبا، دفعة هالشهر 100 د.أ مستحقة اليوم. شكراً إلكم!')], ['in', tr('Transferred just now', 'حوّلتها هلا')]]],
        ['fa-solid fa-check', tr('Atlead watches for the payment', 'أتليد بيراقب الدفعة'), tr('Until you record it', 'لحد ما تسجّلها')]],
      branch: [[tr('Paid', 'دفع'), 'fa-solid fa-check', tr('Reminders stop', 'التذكير بيوقف')], [tr('Still late', 'لسا متأخر'), 'fa-solid fa-bell', tr('You are told after day 7', 'بنخبرك بعد 7 أيام')]] },
    { key: 'review', state: 'build', icon: 'fa-regular fa-star', name: tr('Ask for a Google review', 'اطلب تقييم على Google'),
      text: tr('One message after the sale, to every customer, with your review link.', 'رسالة وحدة بعد البيع، لكل العملاء، مع رابط التقييم.'),
      needs: tr('New code and your Google review link. After 24 hours it needs the official WhatsApp number.', 'كود جديد ورابط تقييمك على Google. وبعد 24 ساعة بدّه رقم واتساب رسمي.'),
      who: 'Nabd', steps: [
        ['fa-solid fa-check', tr('A sale is closed', 'بيعة خلصت'), tr('You recorded the payment', 'سجّلت الدفعة')],
        ['fa-solid fa-paper-plane', tr('One request goes out', 'بينبعت طلب واحد'), tr('Same message to everyone', 'نفس الرسالة للكل'), [['out', tr('Thank you for working with us! If you have a minute, a Google review helps us a lot.', 'شكراً لثقتكم! إذا معكم دقيقة، تقييمكم على Google بيساعدنا كثير.')], ['in', tr('Done, thank you', 'تم، شكراً إلكم')]]]],
      branch: [[tr('They review', 'قيّموا'), 'fa-regular fa-star', tr('You see it here', 'بتشوفه هون')], [tr('They do not', 'ما قيّموا'), 'fa-solid fa-hand', tr('Never asked twice', 'ما بنطلب مرتين')]] },
    { key: 'missed', state: 'paid', icon: 'fa-solid fa-phone', name: tr('Missed call? Message them', 'مكالمة ما رديت عليها؟ راسله'),
      text: tr('They get a message in seconds, before they call someone else.', 'بتوصله رسالة خلال ثواني، قبل ما يتصل بغيرك.'),
      needs: tr('New code, a paid Twilio phone line and the official WhatsApp number.', 'كود جديد، وخط Twilio مدفوع، ورقم واتساب رسمي.'),
      who: 'Sue', steps: [
        ['fa-solid fa-phone', tr('A call you miss', 'مكالمة ما لحقتها'), tr('6:41 pm, after hours', '6:41 المسا، بعد الدوام')],
        ['fa-solid fa-paper-plane', tr('A message goes back', 'بترجعله رسالة'), tr('In seconds', 'خلال ثواني'), [['out', tr('Sorry we missed your call! How can we help you?', 'آسفين ما لحقنا نرد! كيف بنقدر نساعدك؟')], ['in', tr('I want to ask about ads for my shop', 'بدي أسأل عن إعلانات لمحلي')]]],
        ['fa-regular fa-comments', tr('The bot reads the answer', 'البوت بيقرأ الجواب'), tr('Is it urgent?', 'مستعجل؟')]],
      branch: [[tr('Urgent', 'مستعجل'), 'fa-solid fa-bell', tr('You are called in', 'بيناديك')], [tr('Can wait', 'بيستنى'), 'fa-regular fa-calendar', tr('A meeting is offered', 'بينعرض عليه موعد')]] },
    { key: 'winback', state: 'paid', icon: 'fa-solid fa-user-group', name: tr('Win back old customers', 'رجّع العملاء القدام'),
      text: tr('Your new offer to people who asked before and agreed to hear from you.', 'عرضك الجديد للي سألوا قبل ووافقوا يوصلهم منك.'),
      needs: tr('New code, the official WhatsApp number and the customer\'s consent. Meta charges for every message.', 'كود جديد، ورقم واتساب رسمي، وموافقة العميل. Meta بتاخذ على كل رسالة.'),
      who: 'Omar', steps: [
        ['fa-solid fa-user-group', tr('Omar asked two months ago', 'عمر سأل قبل شهرين'), tr('And agreed to get offers', 'ووافق يوصله عروض')],
        ['fa-solid fa-paper-plane', tr('He gets the new offer', 'بيوصله العرض الجديد'), tr('From a message Meta approved', 'من رسالة موافقة عليها Meta'), [['out', tr('Hi Omar, this month: ad management for 100 JOD, with the sales system free. Reply STOP to unsubscribe.', 'أهلين عمر، هالشهر: إدارة إعلانات بـ100 د.أ ونظام المبيعات مجاني. اكتب "إيقاف" لوقف الرسائل.')], ['in', tr('Tell me more', 'احكيلي أكثر')]]]],
      branch: [[tr('Interested', 'مهتم'), 'fa-regular fa-comments', tr('The bot takes over', 'البوت بيستلم')], [tr('"Stop"', '"إيقاف"'), 'fa-solid fa-hand', tr('Never written to again', 'ما بنراسله بعدها')]] }
  ];
  const stateName = (state) => ({ ready: tr('Works today', 'شغّال اليوم'), build: tr('Needs new code', 'بدّه كود جديد'), paid: tr('Needs code and a paid service', 'بدّه كود وخدمة مدفوعة') }[state]);
  const toggle = (a) => `<button type="button" class="pilot-switch" role="switch" aria-checked="${!!pilot.on[a.key]}" aria-label="${esc(a.name)}" data-pilot="${a.key}"></button>`;

  // ---------------- Home
  const count = (n, one, two, few, many) => (n === 1 ? one : n === 2 ? two : `${n} ${n <= 10 ? few : many}`);

  const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
  const people = (n) => tr(`${WORDS[n] || n} customer${n === 1 ? '' : 's'}`, count(n, 'عميل واحد', 'عميلين', 'عملاء', 'عميل'));
  const dayOf = (iso) => dayKey(new Date(iso));

  function dayName(key) {
    const days = Math.round((Date.parse(key) - Date.parse(dayKey(new Date()))) / 864e5);
    return days <= 0 ? tr('today', 'اليوم') : days === 1 ? tr('tomorrow', 'بكرا')
      : new Date(`${key}T00:00`).toLocaleDateString(uiLocale(), { weekday: 'long' });
  }

  function pageHead(first, second, action = '') {
    const now = new Date();
    return `<div><p>${esc(now.toLocaleDateString(uiLocale(), { weekday: 'long', day: 'numeric', month: 'long' }))}${tr(',', '،')} <span class="num">${esc(formatTime(now.toISOString()))}</span></p>
      <h1>${esc(first)} <span>${esc(second)}</span></h1></div>${action}`;
  }

  // The first line is what the day is about; the second is what to do about it.
  function headline(waiting) {
    const quiet = pilot.quiet.length;
    if (quiet) {
      const days = [...new Set(pilot.quiet.map(q => dayOf(q.due_at)))];
      const when = days.length === 1 ? dayName(days[0]) : tr('soon', 'قريب');
      const busy = sending || pilot.sending?.length;
      $('home-head').innerHTML = pageHead(
        tr(`${quiet} chat${quiet === 1 ? ' closes' : 's close'} ${when}.`, `${count(quiet, 'محادثة بتسكّر', 'محادثتين بيسكّروا', 'محادثات بيسكّروا', 'محادثة بتسكّر')} ${when}.`),
        tr(`${people(quiet)} to follow up.`, `لازم تتابع ${people(quiet)}.`),
        `<button type="button" class="btn btn-lead" data-follow-all ${busy ? 'disabled' : ''}>${esc(busy ? tr('Sending…', 'عم تنبعت…') : quiet === 1 ? tr('Message them now', 'ابعتله هلا') : quiet === 2 ? tr('Message both now', 'ابعت للاثنين') : tr(`Message all ${quiet} now`, `ابعت للـ${quiet} كلهم`))}</button>`);
      return;
    }
    $('home-head').innerHTML = pageHead(
      waiting ? tr(`${people(waiting)} ${waiting === 1 ? 'wants' : 'want'} to talk to you.`, `${people(waiting)} ${waiting === 1 ? 'بدّه يحكي' : 'بدهم يحكوا'} معك.`) : tr('All quiet.', 'الأمور تمام.'),
      tr('The bot has the rest.', 'والباقي مع البوت.'),
      pilot.done?.length ? `<span class="lead-done">${icon('fa-solid fa-check')}${esc(tr('Messages sent', 'انبعتت الرسائل'))}</span>` : '');
  }

  function week(real) {
    const start = new Date();
    const closing = pilot.quiet.length ? dayOf(pilot.quiet[0].due_at) : '';
    $('home-week').innerHTML = Array.from({ length: 5 }, (_, i) => {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = dayKey(day);
      const items = [
        ...real.filter(c => c.appointment_at && dayOf(c.appointment_at) === key).map(c => ({ kind: 'meeting', at: c.appointment_at, id: c.id, name: c.customer_name, what: tr('Meeting', 'اجتماع') })),
        ...pilot.quiet.filter(q => dayOf(q.due_at) === key).map(q => ({ kind: 'quiet', at: q.due_at, id: q.conversation_id, name: q.name, what: tr('Closes', 'بتسكّر') })),
        ...pilot.posts.filter(p => dayOf(p.at) === key).map(p => ({ kind: 'post', at: p.at, name: p.title, what: tr('Post', 'منشور') })),
        ...(pilot.done || []).filter(() => i === 0).map(q => ({ kind: 'sent', at: q.sent_at, id: q.conversation_id, name: q.name, what: tr('Messaged', 'انبعتله'), text: q.text }))
      ].sort((a, b) => a.at.localeCompare(b.at));
      const meetings = items.filter(it => it.kind === 'meeting').length;
      const note = key === closing ? tr(`${items.filter(it => it.kind === 'quiet').length} closing`, `${items.filter(it => it.kind === 'quiet').length} بتسكّر`)
        : meetings ? tr(`${meetings} meeting${meetings === 1 ? '' : 's'}`, count(meetings, 'اجتماع', 'اجتماعين', 'اجتماعات', 'اجتماع')) : tr('Free', 'فاضي');
      return `
        <section class="day ${i ? '' : 'is-today'} ${key === closing ? 'is-closing' : ''}">
          <h2>${esc(day.toLocaleDateString(uiLocale(), { weekday: 'short' }))} <b class="num">${day.getDate()}</b> <small>${esc(note)}</small></h2>
          ${items.map(it => `
            <button type="button" class="day-item is-${it.kind}" ${it.id ? `data-home-open="${esc(it.id)}"` : 'data-goto="marketing"'}>
              <strong class="bidi-text">${esc(it.name)}</strong><span>${esc(it.what)} <span class="num">${esc(formatTime(it.at))}</span></span>
            </button>${it.text ? `<p class="day-bubble bidi-text">${esc(it.text)}</p>` : ''}`).join('')}
        </section>`;
    }).join('');
  }

  const initials = (name) => `<span class="initials">${esc(getInitials(name || 'C'))}</span>`;
  const none = (text) => `<li class="none">${esc(text)}</li>`;

  // Customers of the last seven days, those waiting for a person first.
  function newCustomers(real, waiting) {
    const mine = new Set(waiting.map(c => c.id));
    const recent = real.filter(c => !mine.has(c.id) && Date.now() - Date.parse(c.created_at || 0) < 7 * 864e5)
      .sort((a, b) => String(b.last_message_at).localeCompare(String(a.last_message_at)));
    return [...waiting, ...recent].map(c => {
      const name = c.customer_name || tr('Potential customer', 'عميل محتمل');
      const meeting = c.appointment_at && Date.parse(c.appointment_at) > Date.now()
        && tr(`Meeting ${dayName(dayOf(c.appointment_at))}`, `اجتماع ${dayName(dayOf(c.appointment_at))}`);
      const status = mine.has(c.id) ? tr('Wants you', 'بدّه إياك') : meeting || (c.is_bot_active === false ? tr('With you', 'معك') : tr('With the bot', 'مع البوت'));
      return `<li><button type="button" class="person" data-home-open="${esc(c.id)}">${initials(name)}
        <span class="person-text"><strong class="bidi-text">${esc(name)}</strong><span class="bidi-text">${esc(c.customer_requests || c.identified_problem || channelName(conversationChannel(c)))}</span></span>
        <span class="person-status ${mine.has(c.id) ? 'is-you' : ''}">${esc(status)}</span></button></li>`;
    });
  }

  function owedRows(dues, brief) {
    const today = dayKey(new Date());
    const late = (d) => {
      const days = Math.round((Date.parse(today) - Date.parse(d.due)) / 864e5);
      return days > 0 ? tr(`${days} day${days === 1 ? '' : 's'} late`, `متأخر ${count(days, 'يوم', 'يومين', 'أيام', 'يوم')}`)
        : days === 0 ? tr('Due today', 'مستحق اليوم') : tr(`Due ${dayName(d.due)}`, `مستحق ${dayName(d.due)}`);
    };
    return dues.map(d => `
      <li class="person">${initials(d.name)}
        <span class="person-text"><strong class="bidi-text">${esc(d.name)}</strong><span>${esc(late(d))}${d.what && !brief ? `${tr(',', '،')} ${esc(tr(...d.what))}` : ''}</span></span>
        ${d.reminded ? `<span class="owed-done">${esc(tr('Reminder sent', 'انبعت التذكير'))}</span>`
          : d.due < today ? `<button type="button" class="btn btn-remind" data-remind="${esc(d.id)}">${esc(tr('Send a reminder', 'ابعت تذكير'))}</button>` : ''}
        <b class="num">${esc(formatMoney(d.amount))}</b></li>`).join('') || none(tr('Nobody owes you anything.', 'ما في حدا عليه مبلغ إلك.'));
  }

  function money(leads) {
    const now = new Date();
    const monthOf = (d) => dayKey(d).slice(0, 7);
    const all = leads.flatMap(l => l.payments || []);
    const sum = (list) => list.reduce((n, p) => n + p.amount, 0);
    const mine = all.filter(p => p.paid_at.startsWith(monthOf(now)));
    const last = sum(all.filter(p => p.paid_at.startsWith(monthOf(new Date(now.getFullYear(), now.getMonth() - 1, 1)))));
    const total = sum(mine);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const current = Math.min(3, Math.floor((now.getDate() - 1) / 7));
    const weeks = [0, 1, 2, 3].map(i => ({
      label: i === current ? tr('This week', 'هالأسبوع') : tr(`Week ${i + 1}`, `أسبوع ${i + 1}`),
      days: `${i * 7 + 1}–${i === 3 ? end : i * 7 + 7}`,
      value: sum(mine.filter(p => Math.min(3, Math.floor((Number(p.paid_at.slice(8, 10)) - 1) / 7)) === i))
    }));
    const max = Math.max(...weeks.map(w => w.value), 1);
    const gap = total - last;
    const short = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n);
    $('home-money').innerHTML = `
      <div class="money-now">
        <strong>${esc(formatMoney(total))}</strong>
        <span>${esc(!all.length ? tr('No payments recorded yet', 'لسا ما في دفعات مسجلة')
          : gap >= 0 ? tr(`${formatMoney(gap)} up on last month`, `أكثر من الشهر الماضي بـ ${formatMoney(gap)}`)
            : tr(`${formatMoney(-gap)} below last month`, `أقل من الشهر الماضي بـ ${formatMoney(-gap)}`))}</span>
      </div>
      <ol class="money-weeks" aria-label="${esc(tr('Income by week of the month', 'الدخل حسب أسابيع الشهر'))}">${weeks.map((w, i) => `
        <li class="${i === current ? 'is-now' : ''}" title="${w.days}"><b class="num">${w.value ? esc(short(w.value)) : ''}</b><i style="height: ${Math.round((w.value / max) * 58)}px"></i><span>${esc(w.label)}</span></li>`).join('')}
      </ol>`;

    $('home-owed-title').textContent = owes() ? tr('Owed to you', 'إلك عند الناس') : tr('Latest payments', 'آخر الدفعات');
    $('home-owed-total').textContent = owes() ? formatMoney(owedTotal()) : '';
    $('home-owed').innerHTML = owes() ? owedRows(pilot.dues.slice(0, 3), true) : paymentRows(allPayments(leads).slice(0, 3));
  }

  const allPayments = (leads) => leads.flatMap(l => (l.payments || []).map(p => ({ ...p, lead: l }))).sort((a, b) => b.paid_at.localeCompare(a.paid_at));
  const paymentRows = (list) => list.map(p => `
    <li class="person">${initials(p.lead.name)}<span class="person-text"><strong class="bidi-text">${esc(p.lead.name)}</strong><span>${esc(channelName(p.lead.channel))}</span></span>
      <span class="person-status">${esc(formatDay(p.paid_at))}</span><b class="num">${esc(formatMoney(p.amount))}</b></li>`).join('')
    || `${none(tr('No payments recorded yet.', 'لسا ما في دفعات مسجلة.'))}`;
  const owedTotal = () => pilot.dues.reduce((n, d) => n + d.amount, 0);

  function runs() {
    $('home-feed').innerHTML = [...(pilot.sending || []).map(q => ({ busy: true, title: [`Follow-up to ${q.name}`, `متابعة ${q.name}`], at: new Date().toISOString() })), ...pilot.feed].slice(0, 3).map(f => `
      <li><span class="feed-mark ${f.busy ? 'is-busy' : ''}">${f.busy ? '' : icon('fa-solid fa-check')}</span>
        <div><strong>${esc(tr(...f.title))}</strong><span>${esc(f.busy ? tr('On it', 'عم يشتغل عليها') : tr(...f.detail))}</span></div>
        <time class="num">${esc(formatWhen(f.at))}</time></li>`).join('') || `<li class="none">${esc(tr('What Atlead does by itself shows here.', 'اللي بيعمله أتليد لحاله بيظهر هون.'))}</li>`;
    $('home-switches').innerHTML = automations().filter(a => a.state === 'ready')
      .map(a => `<li><button type="button" class="switch-name" data-pilot-open="${a.key}">${esc(a.name)}</button>${toggle(a)}</li>`).join('');
  }

  // ---------------- The pages behind the lists: new customers, owed to you, payments
  function pages(real, leads, waiting) {
    const rows = newCustomers(real, waiting);
    badge('nav-new-count', waiting.length);
    $('home-new').innerHTML = rows.slice(0, 5).join('') || none(tr('Nobody new this week.', 'ما في حدا جديد هالأسبوع.'));
    const list = (id, first, second, body, action) => {
      $(id).innerHTML = `<header class="lead-row">${pageHead(first, second, action)}</header>${body}`;
    };
    if (currentTab === 'new') {
      list('view-new', tr('New customers.', 'عملاء جداد.'), waiting.length ? tr(`${people(waiting.length)} ${waiting.length === 1 ? 'wants' : 'want'} you.`, `${people(waiting.length)} ${waiting.length === 1 ? 'بدّه إياك' : 'بدهم إياك'}.`) : tr('The bot has them all.', 'كلهم مع البوت.'),
        `<div class="sheet"><ul class="people">${rows.join('') || none(tr('Nobody new this week.', 'ما في حدا جديد هالأسبوع.'))}</ul></div>`);
    }
    if (currentTab === 'owed' && owes()) {
      const late = pilot.dues.filter(d => d.due < dayKey(new Date())).length;
      list('view-owed', tr(`${formatMoney(owedTotal())} owed to you.`, `إلك ${formatMoney(owedTotal())}.`), late ? tr(`${people(late)} late.`, `${people(late)} ${late === 1 ? 'متأخر' : 'متأخرين'}.`) : tr('Nobody is late.', 'ما في حدا متأخر.'),
        `${pilot.preview ? `<p class="steps-needs"><span class="pilot-state">${esc(stateName('build'))}</span> ${esc(tr('Atlead does not keep amounts owed yet. Reminders on WhatsApp also need the official number.', 'أتليد لسا ما بيحفظ المبالغ المستحقة. والتذكير على واتساب بدّه كمان رقم رسمي.'))}</p>` : ''}
        <div class="sheet"><ul class="people">${owedRows(pilot.dues)}</ul></div>`);
    }
    if (currentTab === 'payments') {
      const all = allPayments(leads);
      list('view-payments', tr('Payments.', 'الدفعات.'), tr(`${formatMoney(all.reduce((n, p) => n + p.amount, 0))} since the start.`, `${formatMoney(all.reduce((n, p) => n + p.amount, 0))} من البداية.`),
        `<div class="sheet"><ul class="people">${paymentRows(all)}</ul></div>`,
        `<button type="button" class="btn btn-lead" data-new-payment>${esc(tr('Record a payment', 'سجّل دفعة'))}</button>`);
    }
  }

  window.renderDay = function renderDay({ waiting, real, leads }) {
    headline(waiting.length);
    week(real);
    money(leads);
    runs();
    pages(real, leads, waiting);
  };
  window.loadDay = loadPilot;

  const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(r => r.json()).catch(() => ({ success: false, message: tr('That did not work. Try again.', 'ما زبطت. جرّب مرة ثانية.') }));
  const redraw = () => { if (HOME_TABS.includes(currentTab)) renderHome(); if (currentTab === 'automations') renderAutomations(); };

  document.addEventListener('click', async (e) => {
    const flip = e.target.closest('[data-pilot]');
    if (flip) {
      const key = flip.dataset.pilot;
      if (key === 'reply' && pilot.on.reply && !confirm(tr('Stop the bot? New messages will wait in Messages until you answer them yourself.', 'بدك توقف البوت؟ الرسائل الجديدة رح تستنى بصفحة الرسائل لحد ما ترد عليها بنفسك.'))) return;
      const res = await post(`/api/autopilot/${key}`, { on: !pilot.on[key] });
      if (!res.success) return showToast(esc(res.message), 'error');
      await loadPilot();
      redraw();
      document.querySelector(`.view-panel.active [data-pilot="${key}"]`)?.focus();
      return;
    }
    if (e.target.closest('[data-new-payment]')) return window.openPayment();
    const open = e.target.closest('[data-pilot-open]');
    if (open) { switchTab('automations'); return openAutomation(open.dataset.pilotOpen); }

    if (e.target.closest('[data-follow-all]') && !sending) {
      const quiet = pilot.quiet;
      const names = quiet.map(q => q.name).join(tr(', ', '، '));
      if (!confirm(tr(`Send a follow-up message now to: ${names}?`, `أبعت رسالة متابعة هلا لـ: ${names}؟`))) return;
      sending = true;
      pilot.feed = [...quiet.map(q => ({ busy: true, title: [`Follow-up to ${q.name}`, `متابعة ${q.name}`], detail: ['', ''], at: new Date().toISOString() })), ...pilot.feed];
      redraw();
      const [res] = await Promise.all([post('/api/autopilot/follow-up', { ids: quiet.map(q => q.conversation_id) }), new Promise(r => setTimeout(r, 1100))]);
      sending = false;
      await loadPilot();
      if (res.success) tellFailed(); else showToast(esc(res.message), 'error');
      return redraw();
    }
    const remind = e.target.closest('[data-remind]');
    if (remind) {
      remind.disabled = true;
      const res = await post(`/api/autopilot/dues/${encodeURIComponent(remind.dataset.remind)}/remind`);
      if (!res.success) showToast(esc(res.message), 'error');
      await loadPilot();
      redraw();
    }
  });

  // ---------------- Automations
  let timer = null;

  const speed = (s) => (!s ? '—' : s < 90 ? tr(`${s} seconds`, `${s} ${s <= 10 ? 'ثواني' : 'ثانية'}`) : tr(`${Math.round(s / 60)} minutes`, `${Math.round(s / 60)} دقيقة`));

  window.renderAutomations = function renderAutomations() {
    if (openKey) return renderSteps();
    clearInterval(timer);
    const list = automations().filter(a => (pilot.preview || a.state === 'ready') && (filter === 'all' || (filter === 'ready') === (a.state === 'ready')));
    const t = pilot.totals;
    const views = [['all', tr('All', 'الكل')], ['ready', tr('Works today', 'شغّال اليوم')], ['new', tr('Can be added', 'ممكن ينضاف')]];
    $('view-automations').innerHTML = `
      <header class="lead-row">${pageHead(tr('Runs itself.', 'بيشتغل لحاله.'), tr('You talk to buyers.', 'وأنت احكي مع المشترين.'))}</header>
      <dl class="pilot-totals">
        <div><dd class="num">${esc(t.done ?? 0)}</dd><dt>${esc(tr('Things done for you this month', 'شغلة انعملت عنك هالشهر'))}</dt></div>
        <div><dd class="num">${esc(tr(`${t.hours ?? 0} hours`, `${t.hours ?? 0} ساعة`))}</dd><dt>${esc(tr('Saved, at about 3 minutes each', 'توفّرت، على حساب 3 دقايق للوحدة'))}</dt></div>
        <div><dd class="num">${esc(t.back ?? 0)}</dd><dt>${esc(tr('Quiet customers who came back', 'عميل سكت ورجع رد'))}</dt></div>
        <div><dd class="num">${esc(speed(t.seconds))}</dd><dt>${esc(tr('Usual time to answer', 'الوقت المعتاد للرد'))}</dt></div>
      </dl>
      ${pilot.preview ? `<div class="seg pilot-filter" role="group" aria-label="${esc(tr('Show', 'اعرض'))}">${views.map(([k, n]) => `<button type="button" data-pilot-filter="${k}" class="${k === filter ? 'active' : ''}" aria-pressed="${k === filter}">${esc(n)}</button>`).join('')}</div>` : ''}
      <div class="pilot-cards">${list.map(a => `
        <article class="pilot-card is-${a.state}">
          <div class="pilot-top"><span class="pilot-icon">${icon(a.icon)}</span>${a.state === 'ready' ? toggle(a) : `<span class="pilot-state">${esc(stateName(a.state))}</span>`}</div>
          <h2><button type="button" data-pilot-open="${a.key}">${esc(a.name)}</button></h2>
          <p>${esc(a.text)}</p>
          ${a.state === 'ready'
            ? `<footer><span><b class="num">${esc(pilot.month[a.key] ?? 0)}</b> ${esc(a.unit)}</span><span>${esc(tr('This month', 'هالشهر'))}</span></footer>`
            : `<footer class="is-needs">${esc(a.needs)}</footer>`}
        </article>`).join('')}</div>`;
  };

  function renderSteps() {
    clearInterval(timer);
    const a = automations().find(x => x.key === openKey);
    const [main, ...rest] = a.name.split(/(?<=[?؟])\s/);
    $('view-automations').innerHTML = `
      <header class="lead-row">
        <button type="button" class="btn-icon pilot-back" aria-label="${esc(tr('All automations', 'كل الشغل التلقائي'))}">${icon('fa-solid fa-arrow-left dir-arrow')}</button>
        ${pageHead(main, rest.join(' '))}
        ${a.state === 'ready' ? toggle(a) : `<span class="pilot-state">${esc(stateName(a.state))}</span>`}
      </header>
      ${a.needs ? `<p class="steps-needs">${esc(a.needs)}</p>` : ''}
      <div class="steps">
        <div class="steps-flow">
          <ol>${a.steps.map(([ic, title, sub], i) => `<li data-step="${i}"><span class="pilot-icon">${icon(ic)}</span><div><strong>${esc(title)}</strong><span>${esc(sub)}</span></div></li>`).join('')}</ol>
          <div class="steps-branch" data-step="${a.steps.length}">${a.branch.map(([label, ic, title]) => `<div><small>${esc(label)}</small><div class="branch-end"><span class="pilot-icon">${icon(ic)}</span><strong>${esc(title)}</strong></div></div>`).join('')}</div>
          <button type="button" class="btn btn-secondary btn-sm" data-steps-again>${esc(tr('Play again', 'شغّلها مرة ثانية'))}</button>
        </div>
        <div class="phone" aria-label="${esc(tr('What the customer sees', 'اللي بيشوفه العميل'))}">
          <header>${esc(tr('What the customer sees', 'اللي بيشوفه العميل'))}</header>
          <div class="phone-chat" aria-live="polite"></div>
        </div>
      </div>`;
    play(a);
  }

  function play(a) {
    clearInterval(timer);
    const chat = document.querySelector('.phone-chat');
    const marks = [...document.querySelectorAll('[data-step]')];
    let i = -1;
    chat.innerHTML = '';
    const next = () => {
      i++;
      marks.forEach((el, n) => { el.classList.toggle('is-now', n === i); el.classList.toggle('is-past', n < i); });
      (a.steps[i]?.[3] || []).forEach(([side, text]) => {
        const p = document.createElement('p');
        p.className = `is-${side} bidi-text`;
        p.textContent = text;
        chat.append(p);
      });
      if (i >= a.steps.length) clearInterval(timer);
    };
    // No movement for people who asked for less of it: show the end at once.
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { while (i < a.steps.length) next(); return; }
    next();
    timer = setInterval(next, 1500);
  }

  function openAutomation(key) {
    openKey = key;
    renderAutomations();
    document.querySelector('.main-content')?.scrollTo?.(0, 0);
    $('view-automations').scrollTop = 0;
  }
  $('view-automations').addEventListener('click', (e) => {
    const pick = e.target.closest('[data-pilot-filter]')?.dataset.pilotFilter;
    if (pick) { filter = pick; renderAutomations(); $('view-automations').querySelector(`[data-pilot-filter="${pick}"]`).focus(); }
    if (e.target.closest('.pilot-back')) openAutomation(null);
    if (e.target.closest('[data-steps-again]')) play(automations().find(x => x.key === openKey));
  });
  window.automationsOpen = async function automationsOpen() {
    renderAutomations();
    await loadPilot();
    if (!openKey) renderAutomations();
  };
  document.querySelectorAll('[data-tab="automations"], [data-more="automations"]').forEach(el => el.addEventListener('click', () => { if (openKey) openAutomation(null); }, true));
  loadPilot();
})();
