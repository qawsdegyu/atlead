/**
 * Dashboard screens built on top of app.js: Home, the customer stages board,
 * the settings sections, and the bot knowledge page (files, questions, tester).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = escapeHtml;
  const DAY = 864e5;

  const isSimulator = isTestChannel;

  // ---------------- Shared switches
  document.addEventListener('click', (e) => {
    const go = e.target.closest('[data-goto]');
    if (go) switchTab(go.dataset.goto);
  });

  const moreMenu = $('more-menu');
  const setMore = (open) => {
    document.body.classList.toggle('more-open', open);
    $('tab-more')?.setAttribute('aria-expanded', String(open));
  };
  $('tab-more')?.addEventListener('click', () => setMore(!document.body.classList.contains('more-open')));
  $('more-backdrop')?.addEventListener('click', () => setMore(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMore(false); });
  moreMenu?.querySelectorAll('[data-more]').forEach(btn => btn.addEventListener('click', () => {
    setMore(false);
    switchTab(btn.dataset.more);
  }));
  document.querySelectorAll('.tabbar .tab[data-tab]').forEach(t => t.addEventListener('click', () => setMore(false)));

  // ---------------- Home
  let homeLeads = [];
  const HOME_LIMIT = 6;

  function duration(iso) {
    const minutes = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
    const [value, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.round(minutes / 60), 'hour'] : [Math.round(minutes / 1440), 'day'];
    return new Intl.NumberFormat(uiLocale(), { style: 'unit', unit, unitDisplay: 'long' }).format(value);
  }

  function waitingTitle(n) {
    const mark = (text) => `<mark>${text}</mark>`;
    if (!n) return tr(`Nobody is ${mark('waiting for you')}`, `ما في حدا ${mark('بانتظار ردّك')}`);
    const who = n === 1 ? 'عميل واحد' : n === 2 ? 'عميلين' : n <= 10 ? `${n} عملاء` : `${n} عميل`;
    return tr(
      `${n} customer${n === 1 ? ' is' : 's are'} ${mark('waiting for you now')}`,
      `عندك ${who} ${mark('بانتظار ردّك الآن')}`
    );
  }

  // ---------------- Sales: money recorded for customers who came through the conversations
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let salesRange = 6; // months shown in the charts; 1 = this month, day by day
  let salesHtml = '';

  // A round top for the axis, and the lines under it.
  function axisTicks(max) {
    if (!(max > 0)) return [0];
    const rough = max / 3;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].map(n => n * power).find(n => n >= rough);
    return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step);
  }

  const shortNumber = (n) => new Intl.NumberFormat('en-US', n >= 10000 ? { notation: 'compact' } : { maximumFractionDigits: 2 }).format(n);

  function columnChart(points, label) {
    const ticks = axisTicks(Math.max(...points.map(p => p.value)));
    const top = ticks[ticks.length - 1] || 1;
    const best = points.reduce((a, b) => (b.value > a.value ? b : a));
    // Few columns: every amount is written. Many: only the best day, the rest on hover.
    const written = (p) => p.value > 0 && (points.length <= 6 || p === best);
    return `
      <div class="chart-columns ${points.length > 12 ? 'is-dense' : ''}" tabindex="0" role="group" aria-label="${esc(label)}">
        <div class="chart-grid" aria-hidden="true">${ticks.map(t => `<span style="bottom: ${(t / top) * 100}%"><b class="num">${esc(shortNumber(t))}</b></span>`).join('')}</div>
        <ol style="grid-template-columns: repeat(${points.length}, minmax(0, 1fr))">${points.map(p => `
          <li data-tip="${esc(p.name)}" data-tip-value="${esc(formatMoney(p.value))}">
            <div>${written(p) ? `<b class="num">${esc(shortNumber(p.value))}</b>` : ''}<i style="height: ${(p.value / top) * 100}%"></i></div>
            <span>${esc(p.tick)}</span>
          </li>`).join('')}
        </ol>
      </div>
      <details class="chart-table"><summary>${esc(tr('Show as a table', 'اعرضها كجدول'))}</summary>
        <table class="sales-table"><tbody>${points.filter(p => p.value || points.length <= 12).map(p => `<tr><td>${esc(p.name)}</td><td class="num">${esc(formatMoney(p.value))}</td></tr>`).join('')}</tbody></table>
      </details>`;
  }

  // rows: { name, value, text, tip }
  function barChart(rows, tone) {
    const max = Math.max(...rows.map(r => r.value), 1);
    return `<ul class="chart-bars ${tone}">${rows.map(r => `
      <li data-tip="${esc(r.name)}" data-tip-value="${esc(r.tip || r.text)}">
        <span>${esc(r.name)}</span><div><i style="width: ${(r.value / max) * 100}%"></i></div><b class="num">${esc(r.text)}</b>
      </li>`).join('')}</ul>`;
  }

  function renderSales(leads) {
    const now = new Date();
    const monthStart = (back) => new Date(now.getFullYear(), now.getMonth() - back, 1);
    const from = dayKey(monthStart(salesRange - 1));
    const before = dayKey(monthStart(salesRange * 2 - 1));
    const sum = (list) => list.reduce((n, p) => n + p.amount, 0);
    const all = leads.flatMap(l => (l.payments || []).map(p => ({ ...p, lead: l })))
      .sort((a, b) => b.paid_at.localeCompare(a.paid_at) || b.id.localeCompare(a.id));
    const payments = all.filter(p => p.paid_at >= from);
    const contacted = leads.filter(l => l.created_at && dayKey(new Date(l.created_at)) >= from);

    const unpaid = leads.filter(l => purchaseStatus(l) === 'won' && !leadPaid(l)).length;
    const missing = unpaid ? `<p class="sales-missing">${esc(tr(
      `${unpaid} customer${unpaid === 1 ? '' : 's'} bought with no amount recorded.`,
      unpaid === 1 ? 'في عميل اشترى وما تسجّل شو دفع.' : unpaid === 2 ? 'في عميلين اشتروا وما تسجّل شو دفعوا.' : `في ${unpaid} ${unpaid <= 10 ? 'عملاء' : 'عميل'} اشتروا وما تسجّل شو دفعوا.`))}
      <button type="button" class="btn-link" data-pay-missing>${esc(tr('Record it', 'سجّل المبلغ'))}</button></p>` : '';

    const month = (d, style) => d.toLocaleDateString(uiLocale(), { month: style });
    const points = salesRange === 1
      ? Array.from({ length: new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() }, (_, i) => {
        const key = dayKey(new Date(now.getFullYear(), now.getMonth(), i + 1));
        return { name: formatDay(key), tick: i % 5 ? '' : String(i + 1), value: sum(payments.filter(p => p.paid_at === key)) };
      })
      : Array.from({ length: salesRange }, (_, i) => {
        const d = monthStart(salesRange - 1 - i);
        return {
          name: `${month(d, 'long')} ${d.getFullYear()}`,
          // Twelve Arabic month names do not fit side by side: use the month's number.
          tick: salesRange === 12 ? tr(month(d, 'short'), String(d.getMonth() + 1)) : month(d, 'short'),
          value: sum(payments.filter(p => p.paid_at.startsWith(dayKey(d).slice(0, 7))))
        };
      });

    const ranges = [[1, tr('This month', 'هالشهر')], [6, tr('6 months', '6 شهور')], [12, tr('12 months', '12 شهر')]];
    const rangeName = { 1: tr('Income this month', 'الدخل هالشهر'), 6: tr('Income in the last 6 months', 'الدخل بآخر 6 شهور'), 12: tr('Income in the last 12 months', 'الدخل بآخر 12 شهر') }[salesRange];
    const beforeName = { 1: tr('Last month', 'الشهر الماضي'), 6: tr('The 6 months before', 'الستة شهور اللي قبلها'), 12: tr('The 12 months before', 'السنة اللي قبلها') }[salesRange];
    const chartTitle = salesRange === 1 ? tr('Income by day (JOD)', 'الدخل باليوم (د.أ)') : tr('Income by month (JOD)', 'الدخل بالشهر (د.أ)');

    // Where it came from: money once there is some, customers until then.
    const byChannel = (list, channelOf, amountOf) => {
      const totals = new Map();
      list.forEach(x => totals.set(channelName(channelOf(x)), (totals.get(channelName(channelOf(x))) || 0) + amountOf(x)));
      return [...totals].map(([name, value]) => ({ name: name || tr('Other', 'غير ذلك'), value })).sort((a, b) => b.value - a.value);
    };
    const channels = payments.length
      ? byChannel(payments, p => p.lead.channel, p => p.amount).map(r => ({ ...r, text: formatMoney(r.value) }))
      : byChannel(contacted, l => l.channel, () => 1).map(r => ({ ...r, text: String(r.value) }));

    // Each step is part of the one before it.
    const bought = contacted.filter(l => purchaseStatus(l) === 'won').length;
    const close = contacted.filter(l => purchaseStatus(l) === 'won' || l.classification === 'Hot' || Number(l.buying_probability) >= 75).length;
    const share = (n) => tr(`${n} (${Math.round((n / contacted.length) * 100)}% of those contacted)`, `${n} (${Math.round((n / contacted.length) * 100)}% من اللي تواصلنا معهم)`);
    const steps = [[tr('Contacted', 'تواصلنا معهم'), contacted.length], [tr('Close to buying', 'قريبين من الشراء'), close], [tr('Bought', 'اشتروا'), bought]]
      .map(([name, value]) => ({ name, value, text: String(value), tip: share(value) }));
    const nobody = `<p class="sales-empty">${esc(tr('No new customers in this period.', 'ما في عملاء جداد بهالفترة.'))}</p>`;

    const html = `
      <div class="seg sales-range" role="group" aria-label="${esc(tr('Period', 'الفترة'))}">${ranges.map(([n, name]) =>
        `<button type="button" data-sales-range="${n}" aria-pressed="${n === salesRange}" class="${n === salesRange ? 'active' : ''}">${esc(name)}</button>`).join('')}</div>
      <div class="sales-top">
        <div class="sales-now">
          <span>${esc(rangeName)}</span>
          <strong>${esc(formatMoney(sum(payments)))}</strong>
          <dl>
            <div><dt>${esc(beforeName)}</dt><dd class="num">${esc(formatMoney(sum(all.filter(p => p.paid_at >= before && p.paid_at < from))))}</dd></div>
            <div><dt>${esc(tr('Customers who paid', 'عملاء دفعوا'))}</dt><dd class="num">${new Set(payments.map(p => p.lead.id)).size}</dd></div>
            <div><dt>${esc(tr('Since the start', 'من البداية'))}</dt><dd class="num">${esc(formatMoney(sum(all)))}</dd></div>
          </dl>
        </div>
        <section class="chart">
          <h3>${esc(chartTitle)}</h3>
          ${payments.length ? columnChart(points, chartTitle) : `<div class="chart-none"><p>${esc(all.length
            ? tr('No payments in this period.', 'ما في دفعات بهالفترة.')
            : tr('No payments recorded yet. When a customer pays, record the amount and the chart starts here.', 'لسا ما في دفعات مسجلة. لما يدفع عميل، سجّل المبلغ والرسم بيبدأ هون.'))}</p></div>`}
        </section>
      </div>
      ${missing}
      <div class="sales-pair">
        <section class="chart">
          <h3>${esc(payments.length ? tr('Income by channel', 'الدخل حسب القناة') : tr('Customers contacted, by channel', 'العملاء اللي تواصلنا معهم، حسب القناة'))}</h3>
          ${channels.length ? barChart(channels, payments.length ? 'is-money' : '') : nobody}
        </section>
        <section class="chart">
          <h3>${esc(tr('From first message to sale', 'من أول رسالة للبيع'))}</h3>
          ${contacted.length ? barChart(steps, '') : nobody}
        </section>
      </div>
      ${payments.length ? `<table class="sales-table">
        <caption>${esc(tr('Latest payments', 'آخر الدفعات'))}</caption>
        <tbody>${payments.slice(0, 5).map(p => `
          <tr>
            <td>${p.lead.conversation_id ? `<button type="button" class="bidi-text" data-home-open="${esc(p.lead.conversation_id)}">${esc(p.lead.name)}</button>` : `<span class="bidi-text">${esc(p.lead.name)}</span>`}</td>
            <td>${esc(channelName(p.lead.channel))}</td>
            <td>${esc(formatDay(p.paid_at))}</td>
            <td class="num">${esc(formatMoney(p.amount))}</td>
          </tr>`).join('')}</tbody>
      </table>` : ''}`;
    // Home refreshes on its own: leave the charts alone when nothing changed.
    if (html === salesHtml) return;
    salesHtml = html;
    hideTip();
    $('home-sales-body').innerHTML = html;
  }

  // One tooltip for every chart: mouse, touch, or arrow keys on the income chart.
  const tip = document.createElement('div');
  tip.className = 'chart-tip no-i18n';
  tip.hidden = true;
  tip.append(document.createElement('b'), document.createElement('span'));
  $('home-sales-body').after(tip);
  function hideTip() {
    tip.hidden = true;
    document.querySelectorAll('[data-tip].is-on').forEach(el => el.classList.remove('is-on'));
  }
  function showTip(el) {
    if (el.classList.contains('is-on')) return;
    hideTip();
    el.classList.add('is-on');
    tip.firstChild.textContent = el.dataset.tipValue;
    tip.lastChild.textContent = el.dataset.tip;
    tip.hidden = false;
    const mark = (el.querySelector('i') || el).getBoundingClientRect();
    const half = tip.offsetWidth / 2;
    const x = Math.min(Math.max(mark.left + mark.width / 2, half + 8), document.documentElement.clientWidth - half - 8);
    tip.style.left = `${x - half}px`;
    tip.style.top = `${Math.max(8, mark.top - tip.offsetHeight - (el.closest('.chart-columns') ? 28 : 8))}px`;
  }
  const salesBody = $('home-sales-body');
  salesBody.addEventListener('pointerover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el) showTip(el); else hideTip();
  });
  salesBody.addEventListener('pointerleave', hideTip);
  salesBody.addEventListener('focusout', hideTip);
  document.addEventListener('scroll', hideTip, true);
  salesBody.addEventListener('keydown', (e) => {
    const chart = e.target.closest('.chart-columns');
    if (!chart || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const items = [...chart.querySelectorAll('[data-tip]')];
    const at = items.findIndex(el => el.classList.contains('is-on'));
    const forward = (e.key === 'ArrowRight') === (getComputedStyle(chart).direction === 'ltr');
    showTip(items[at < 0 ? items.length - 1 : Math.min(items.length - 1, Math.max(0, at + (forward ? 1 : -1)))]);
  });
  salesBody.addEventListener('click', (e) => {
    const range = e.target.closest('[data-sales-range]')?.dataset.salesRange;
    if (!range) return;
    salesRange = Number(range);
    renderHome();
    salesBody.querySelector(`[data-sales-range="${range}"]`).focus();
  });

  const payDialog = $('payment-dialog');
  const payError = (text) => { $('payment-error').textContent = text; $('payment-error').hidden = !text; };
  window.openPayment = async function openPayment(leadId) {
    await loadHomeLeads();
    const order = (l) => (purchaseStatus(l) === 'won' ? (leadPaid(l) ? 1 : 0) : 2);
    const list = homeLeads.filter(l => !isSimulator(l.channel)).sort((a, b) => order(a) - order(b));
    if (!list.length) return showToast(tr('There are no customers yet', 'لسا ما في عملاء'), 'info');
    $('payment-lead').innerHTML = `<option value="">${esc(tr('Choose a customer', 'اختار العميل'))}</option>` + list.map(l =>
      `<option value="${esc(l.id)}">${esc([l.name || tr('Potential customer', 'عميل محتمل'), l.phone || channelName(l.channel)].filter(Boolean).join(' · '))}</option>`).join('');
    $('payment-lead').value = leadId || '';
    $('payment-amount').value = '';
    $('payment-date').value = $('payment-date').max = dayKey(new Date());
    payError('');
    payDialog.showModal();
    $(leadId ? 'payment-amount' : 'payment-lead').focus();
  };
  $('payment-cancel')?.addEventListener('click', () => payDialog.close());
  $('payment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('payment-save').disabled = true;
    try {
      const res = await fetch(`/api/leads/${encodeURIComponent($('payment-lead').value)}/payments`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: $('payment-amount').value, paid_at: $('payment-date').value })
      });
      const data = await res.json();
      if (!data.success) return payError(data.message);
      payDialog.close();
      showToast(esc(data.message), 'success');
      if (currentTab === 'crm') loadLeads();
      await loadHomeLeads();
      renderHome();
    } catch {
      payError(tr('The payment was not saved. Try again.', 'الدفعة ما انحفظت. جرّب مرة ثانية.'));
    } finally {
      $('payment-save').disabled = false;
    }
  });
  $('home-add-payment')?.addEventListener('click', () => openPayment());

  window.renderHome = function renderHome() {
    const waiting = conversations.filter(needsAgent)
      .sort((a, b) => (Number(b.interest_score) || 0) - (Number(a.interest_score) || 0));

    $('home-title').innerHTML = waitingTitle(waiting.length);
    $('home-sub').textContent = waiting.length
      ? tr('The bot qualified them and prepared a summary. Closest to buying first.', 'البوت أهّلهم وجهّز ملخصهم. الأقرب للشراء أولاً.')
      : tr('The bot is handling the conversations. Customers who need you will appear here.', 'البوت ماسك المحادثات. أي عميل بحاجتك رح يظهر هون.');

    const list = $('home-waiting');
    list.innerHTML = waiting.slice(0, HOME_LIMIT).map((c) => {
      const lead = homeLeads.find(l => l.conversation_id === c.id);
      const channel = conversationChannel(c);
      const last = c.messages?.[c.messages.length - 1]?.content;
      const reason = c.handoff_reason || lead?.customer_summary || c.identified_problem || last || '';
      return `
        <li class="no-i18n">
          <div class="home-who">
            <div class="home-who-top">
              <strong class="bidi-text">${esc(c.customer_name || tr('Potential customer', 'عميل محتمل'))}</strong>
              <span>${esc(channelName(channel))}</span>
              <span>${esc(tr(`${Number(c.interest_score) || 0}% likely to buy`, `احتمال شرائه ${Number(c.interest_score) || 0}%`))}</span>
            </div>
            <p class="bidi-text">${esc(reason)}</p>
          </div>
          <span class="home-since">${esc(duration(c.handoff_at))}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-home-open="${esc(c.id)}">${esc(tr('Open conversation', 'افتح المحادثة'))}</button>
        </li>`;
    }).join('') + (waiting.length > HOME_LIMIT
      ? `<li class="home-more"><button type="button" class="btn-link no-i18n" data-home-all>${esc(tr(`Show all ${waiting.length}`, `شوف الكل (${waiting.length})`))}</button></li>`
      : '');

    const real = conversations.filter(c => !isSimulator(conversationChannel(c)));
    const leads = homeLeads.filter(l => !isSimulator(l.channel));
    $('home-stat-new').textContent = real.filter(c => Date.now() - Date.parse(c.created_at || 0) < 7 * DAY).length;
    $('home-stat-hot').textContent = leads.filter(l => l.classification === 'Hot' || Number(l.buying_probability) >= 75).length;
    $('home-stat-ready').textContent = real.filter(c => ['deal_closing', 'handed_off'].includes(c.lead_stage) || c.is_bot_active === false).length;
    $('home-stat-won').textContent = leads.filter(l => purchaseStatus(l) === 'won').length;

    renderSales(leads);

    const today = new Date().toDateString();
    const appts = real.filter(c => c.appointment_at && new Date(c.appointment_at).toDateString() === today)
      .sort((a, b) => Date.parse(a.appointment_at) - Date.parse(b.appointment_at));
    $('home-appointments').innerHTML = appts.map(c => `
      <li class="no-i18n">
        <span class="num">${esc(formatTime(c.appointment_at))}</span>
        <button type="button" class="bidi-text" data-home-open="${esc(c.id)}">${esc(c.customer_name || tr('Potential customer', 'عميل محتمل'))}</button>
        ${/^https?:\/\//i.test(c.appointment_link || '') ? `<a href="${esc(c.appointment_link)}" target="_blank" rel="noopener">${esc(tr('Meeting link', 'رابط الاجتماع'))}</a>` : ''}
      </li>`).join('') || `<li class="home-none no-i18n">${esc(tr('No appointments today.', 'ما في مواعيد اليوم.'))}</li>`;
  };

  async function loadHomeLeads() {
    const data = await fetch('/api/leads').then(r => r.json()).catch(() => null);
    if (!data?.success) return;
    homeLeads = data.leads;
    rememberClosed(homeLeads);
  }

  window.homeOpen = async function homeOpen() {
    renderHome();
    await Promise.all([loadConversations(), loadHomeLeads()]);
    renderHome();
  };

  $('view-home')?.addEventListener('click', (e) => {
    const open = e.target.closest('[data-home-open]');
    if (open) return openConversation(open.dataset.homeOpen);
    if (e.target.closest('[data-pay-missing]')) {
      const lead = homeLeads.find(l => !isSimulator(l.channel) && purchaseStatus(l) === 'won' && !leadPaid(l));
      return openPayment(lead?.id);
    }
    if (e.target.closest('[data-home-all]')) {
      switchTab('inbox');
      document.querySelector('.filter-chip[data-filter="waiting"]')?.click();
    }
  });
  $('home-test-bot')?.addEventListener('click', () => $('btn-open-simulator')?.click());
  $('home-new-post')?.addEventListener('click', () => { switchTab('marketing'); $('mk-btn-new-plan')?.focus(); });

  const homeSearch = $('home-search');
  const homeResults = $('home-search-results');
  const renderHomeSearch = () => {
    const q = homeSearch.value.trim().toLowerCase();
    homeResults.hidden = !q;
    if (!q) return;
    const hits = conversations.filter(c => [c.customer_name, c.customer_phone, c.customer_handle]
      .some(v => String(v || '').toLowerCase().includes(q))).slice(0, 8);
    homeResults.innerHTML = hits.map(c => `
      <button type="button" class="no-i18n" data-home-open="${esc(c.id)}">
        <strong class="bidi-text">${esc(c.customer_name || tr('Potential customer', 'عميل محتمل'))}</strong>
        <span dir="ltr">${esc(c.customer_phone || c.customer_handle || channelName(conversationChannel(c)))}</span>
      </button>`).join('') || `<p class="no-i18n">${esc(tr('No customer matches this search', 'ما في عميل بهالاسم أو الرقم'))}</p>`;
  };
  homeSearch?.addEventListener('input', renderHomeSearch);
  homeSearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { homeSearch.value = ''; renderHomeSearch(); }
    if (e.key === 'Enter') homeResults.querySelector('[data-home-open]')?.click();
  });
  document.addEventListener('click', (e) => {
    if (homeResults && !e.target.closest('.home-bar')) homeResults.hidden = true;
  });

  // ---------------- Customers: table or stages
  const CRM_VIEW_KEY = 'atlead_crm_view';
  function setCrmView(view) {
    const stages = view === 'stages';
    localStorage.setItem(CRM_VIEW_KEY, stages ? 'stages' : 'table');
    $('crm-board').hidden = !stages;
    $('crm-table-wrap').hidden = stages;
    document.querySelectorAll('[data-crm-view]').forEach(b => {
      const on = b.dataset.crmView === (stages ? 'stages' : 'table');
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  document.querySelectorAll('[data-crm-view]').forEach(b => b.addEventListener('click', () => setCrmView(b.dataset.crmView)));
  setCrmView(localStorage.getItem(CRM_VIEW_KEY));
  $('crm-search')?.addEventListener('input', () => { if (lastLeads) renderLeadsTable(lastLeads); });

  window.renderCrmBoard = function renderCrmBoard(leads) {
    const columns = ['discovery', 'qualified', 'pending_human', 'won'];
    if (leads.some(l => leadColumn(l) === 'lost')) columns.push('lost');
    $('crm-board').innerHTML = columns.map(col => {
      const items = leads.filter(l => leadColumn(l) === col)
        .sort((a, b) => (Number(b.buying_probability) || 0) - (Number(a.buying_probability) || 0));
      return `
        <section class="board-col no-i18n" aria-label="${esc(leadColumnName(col))}">
          <h3>${esc(leadColumnName(col))} <span class="num">${items.length}</span></h3>
          ${items.map(l => {
            const problem = l.customer_requests || l.identified_problem;
            const body = `
              <span class="board-top"><strong class="bidi-text">${esc(l.name || tr('Potential customer', 'عميل محتمل'))}</strong><span class="num">${Number(l.buying_probability) || 0}%</span></span>
              <span class="board-problem bidi-text">${esc(problem || tr('Problem not set yet', 'المشكلة لسا ما تحددت'))}</span>
              <span class="board-foot"><span class="ch-dot ${esc(l.channel || '')}">${esc(channelName(l.channel))}</span><span class="num">${esc(leadPaid(l) ? formatMoney(leadPaid(l)) : l.assigned_to_name || '')}</span></span>`;
            return l.conversation_id
              ? `<button type="button" class="board-card" data-open-conv="${esc(l.conversation_id)}">${body}</button>`
              : `<div class="board-card">${body}</div>`;
          }).join('') || `<p class="board-none">${esc(tr('No customers here', 'ما في عملاء هون'))}</p>`}
        </section>`;
    }).join('');
  };
  $('crm-board')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-conv]');
    if (card) openConversation(card.dataset.openConv);
  });

  // ---------------- Settings: sections, and connections as a list
  const setBody = $('set-body');
  let openConn = null;

  function applySettingsSection() {
    const section = setBody.dataset.active;
    setBody.querySelectorAll('[data-section]').forEach(card => {
      const inSection = card.dataset.section === section;
      const visible = openConn ? card.dataset.conn === openConn : inSection && !card.dataset.conn;
      card.classList.toggle('is-off', !visible);
    });
    $('set-back').hidden = !openConn;
    document.querySelectorAll('.set-nav [data-set]').forEach(b => {
      b.classList.toggle('active', b.dataset.set === section);
      b.setAttribute('aria-pressed', String(b.dataset.set === section));
    });
  }

  window.showSettingsSection = function showSettingsSection(section, conn = null) {
    if (!setBody) return;
    setBody.dataset.active = section;
    openConn = conn;
    applySettingsSection();
    $('view-settings').scrollTo?.(0, 0);
  };
  document.querySelectorAll('.set-nav [data-set]').forEach(b => b.addEventListener('click', () => showSettingsSection(b.dataset.set)));
  $('set-back')?.addEventListener('click', () => showSettingsSection('connect'));

  const connections = (s) => [
    { key: 'whatsapp', icon: 'fa-brands fa-whatsapp', name: tr('WhatsApp', 'واتساب'),
      hint: s.whatsapp?.qr_connected_number ? `+${s.whatsapp.qr_connected_number}` : tr('The number customers write to', 'الرقم اللي بيكتبوا عليه العملاء'),
      on: (s.whatsapp?.mode || 'qr') === 'qr' ? !!s.whatsapp?.qr_connected_number : !!(s.whatsapp?.phone_number_id && s.whatsapp?.access_token) },
    { key: 'meta', icon: 'fa-brands fa-meta', name: tr('Facebook and Instagram', 'فيسبوك وإنستغرام'),
      hint: tr('The page, the account and the comments', 'الصفحة والحساب والتعليقات'), on: !!s.meta?.page_access_token },
    { key: 'sheets', icon: 'fa-solid fa-table', name: 'Google Sheets',
      hint: tr('A row for every customer', 'صف لكل عميل'), on: !!(s.google_sheets?.webhook_url || s.google_sheets?.sheet_id) },
    { key: 'calendar', icon: 'fa-regular fa-calendar-check', name: tr('Appointments', 'المواعيد'),
      hint: 'Google Calendar', on: !!s.calendar?.oauth_email },
    { key: 'supabase', icon: 'fa-solid fa-database', name: tr('Database', 'قاعدة البيانات'),
      hint: tr('Keeps every conversation', 'حفظ المحادثات أول بأول'), on: !!(s.supabase?.url && (s.supabase?.service_role_key || s.supabase?.anon_key)) },
    { key: 'telegram', icon: 'fa-brands fa-telegram', name: tr('Telegram bot', 'بوت تليجرام'),
      hint: tr('Morning message and alerts', 'رسالة الصباح والتنبيهات'), on: !!s.telegram?.bot_token },
    { key: 'gmail', icon: 'fa-regular fa-envelope', name: tr('Gmail alerts', 'Gmail للتنبيهات'),
      hint: tr('Emails the team about ready customers', 'بيبعت للفريق عن العملاء الجاهزين'), on: !!s.notifications?.gmail_app_password },
    { key: 'phone', icon: 'fa-solid fa-phone', name: tr('Phone line', 'خط الهاتف'),
      hint: tr('AI answers calls to your number', 'الذكاء الاصطناعي بيرد على رقمك'), on: !!(s.phone_ai?.enabled && s.phone_ai?.twilio_auth_token) },
    { key: 'ai', icon: 'fa-solid fa-microchip', name: tr('AI and voice', 'الذكاء الاصطناعي والصوت'),
      hint: tr('The model that writes the replies', 'النموذج اللي بيكتب الردود'),
      on: ['openrouter_api_key', 'gemini_api_key', 'openai_api_key', 'anthropic_api_key'].some(k => s.ai?.[k]) }
  ];

  window.renderConnections = function renderConnections(s) {
    const rows = connections(s);
    if ($('conn-rows')) {
      $('conn-rows').innerHTML = rows.map(c => `
        <li class="no-i18n">
          <span class="conn-icon"><i class="${c.icon}"></i></span>
          <div><strong>${esc(c.name)}</strong><span>${esc(c.hint)}</span></div>
          <span class="tag ${c.on ? 'tag-on' : 'tag-wait'}">${esc(c.on ? tr('Connected', 'متصل') : tr('Needs connecting', 'بدّه ربط'))}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-conn-open="${c.key}">${esc(c.on ? tr('Manage', 'إدارة') : tr('Connect', 'اربط'))}</button>
        </li>`).join('');
    }
    const live = rows.some(c => ['whatsapp', 'meta'].includes(c.key) && c.on);
    $('bot-live-dot')?.classList.toggle('is-off', !live);
    if ($('bot-live-label')) $('bot-live-label').textContent = live ? tr('The bot is on and replying', 'البوت شغّال ويرد الآن') : tr('No channel is connected yet', 'ما في قناة مربوطة لسا');
  };
  $('conn-rows')?.addEventListener('click', (e) => {
    const key = e.target.closest('[data-conn-open]')?.dataset.connOpen;
    if (!key) return;
    if (key === 'telegram') { switchTab('marketing'); document.querySelector('.mk-subtab[data-mk="setup"]')?.click(); return; }
    if (key === 'gmail') return showSettingsSection('alerts');
    showSettingsSection('connect', key);
  });
  if (setBody) applySettingsSection();

  // ---------------- Bot knowledge
  let kbKey = null;          // a document id, or: new / extra / prompt
  let kbView = 'questions';  // questions / text
  let kbEditing = null;      // first line of the question being edited, or 'new'
  let kbDirty = false;
  const TAG = /^(\s*)(س|سؤال|q|question|ج|جواب|a|answer|كلمات|k|keywords)(\s*[:：]\s*)(.*)$/i;
  const kind = (tag) => (/^(س|سؤال|q|question)$/i.test(tag) ? 'q' : /^(ج|جواب|a|answer)$/i.test(tag) ? 'a' : 'k');

  // Finds the "س: / ج:" pairs and remembers their lines, so an edit touches only those lines.
  function parseQuestions(content, isFaq) {
    const lines = String(content || '').split('\n');
    const items = [];
    let cur = null;
    let field = null;
    lines.forEach((raw, i) => {
      const m = raw.replace(/\r$/, '').match(TAG);
      if (m) {
        const k = kind(m[2]);
        if (k === 'q') { cur = { q: [i, i], a: null, end: i }; items.push(cur); field = 'q'; }
        else if (cur && k === 'a' && !cur.a) { cur.a = [i, i]; cur.end = i; field = 'a'; }
        else if (cur && k === 'k') { cur.end = i; field = null; }
        else field = null;
      } else if (!isFaq && /^\s*(#{1,6}\s|-{3,}|={3,}|\*{3,})/.test(raw)) {
        cur = null; field = null;
      } else if (cur && field && raw.trim()) {
        cur[field][1] = i; cur.end = i;
      }
    });
    const read = ([from, to]) => lines.slice(from, to + 1)
      .map((l, i) => (i ? l : l.replace(TAG, '$4')).trim()).filter(Boolean).join('\n');
    return items.filter(it => it.a).map(it => ({ ...it, question: read(it.q), answer: read(it.a) }));
  }

  function replaceQuestion(content, item, question, answer) {
    const lines = String(content || '').split('\n');
    const prefix = (i) => { const m = lines[i].match(TAG); return m[1] + m[2] + m[3]; };
    const block = [prefix(item.q[0]) + question, ...lines.slice(item.q[1] + 1, item.a[0]), prefix(item.a[0]) + answer];
    lines.splice(item.q[0], item.a[1] - item.q[0] + 1, ...block);
    return lines.join('\n');
  }

  function removeQuestion(content, item) {
    const lines = String(content || '').split('\n');
    let count = item.end - item.q[0] + 1;
    if (lines[item.q[0] + count] !== undefined && !lines[item.q[0] + count].trim()) count++;
    lines.splice(item.q[0], count);
    return lines.join('\n');
  }

  const kbDoc = () => (lastKnowledge?.documents || []).find(d => String(d.id) === String(kbKey));

  async function saveDoc(id, patch) {
    try {
      const res = await fetch(`/api/knowledge/${encodeURIComponent(id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch)
      });
      const data = await res.json();
      showToast(esc(data.message || (data.success ? tr('Saved', 'تم الحفظ') : tr('Save failed', 'فشل الحفظ'))), data.success ? 'success' : 'error');
      if (!data.success) return false;
      kbEditing = null;
      kbDirty = false;
      await loadKnowledge();
      return true;
    } catch (err) {
      showToast(esc(tr('Failed to save document: ', 'فشل حفظ الوثيقة: ') + err.message), 'error');
      return false;
    }
  }

  const leaveOk = () => !kbDirty || confirm(tr('You have changes that are not saved. Leave them?', 'في تعديلات ما انحفظت. تتركها؟'));

  function questionForm(item) {
    return `
      <form class="kb-q-form" data-q-form="${item ? item.q[0] : 'new'}">
        <label class="form-label">${esc(tr('Question', 'السؤال'))}<input class="form-control" name="q" value="${esc(item?.question || '')}" required></label>
        <label class="form-label">${esc(tr('Answer', 'الجواب'))}<textarea class="form-control" name="a" rows="4" required>${esc(item?.answer || '')}</textarea></label>
        <div class="kb-q-actions">
          <button type="submit" class="btn btn-primary btn-sm">${esc(tr('Save', 'حفظ'))}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-q-cancel>${esc(tr('Cancel', 'إلغاء'))}</button>
          ${item ? `<button type="button" class="btn btn-secondary btn-sm btn-danger-ghost" data-q-delete="${item.q[0]}">${esc(tr('Delete', 'حذف'))}</button>` : ''}
        </div>
      </form>`;
  }

  function renderKbEditor() {
    const box = $('kb-documents-editor');
    const doc = kbDoc();
    $('kb-new-card').hidden = kbKey !== 'new';
    $('kb-extra-card').hidden = kbKey !== 'extra';
    $('kb-prompt-card').hidden = kbKey !== 'prompt';
    if (!doc) { box.innerHTML = ''; return; }

    const questions = parseQuestions(doc.content, doc.is_faq);
    const view = questions.length ? kbView : 'text';
    box.innerHTML = `
      <div class="panel no-i18n" data-kb-doc="${esc(doc.id)}">
        <div class="panel-head">
          <h3 class="panel-title bidi-text">${esc(doc.title || tr('Document', 'وثيقة'))}</h3>
          <label class="switch"><input type="checkbox" id="kb-doc-active" ${doc.is_active !== false ? 'checked' : ''}> <span>${esc(tr('The bot uses it', 'البوت بيستخدمه'))}</span></label>
        </div>
        ${questions.length ? `
          <div class="kb-tools">
            <div class="seg" role="group">
              <button type="button" class="${view === 'questions' ? 'active' : ''}" data-kb-view="questions">${esc(tr('Questions', 'الأسئلة'))} (${questions.length})</button>
              <button type="button" class="${view === 'text' ? 'active' : ''}" data-kb-view="text">${esc(tr('Full text', 'النص الكامل'))}</button>
            </div>
            ${view === 'questions' ? `
              <label class="home-search"><i class="fa-solid fa-magnifying-glass"></i><input type="search" id="kb-q-search" placeholder="${esc(tr('Search the questions', 'دوّر بالأسئلة'))}"></label>
              <button type="button" class="btn btn-primary btn-sm" data-q-new><i class="fa-solid fa-plus"></i> ${esc(tr('New question', 'سؤال جديد'))}</button>` : ''}
          </div>` : ''}
        ${view === 'questions' ? `
          ${kbEditing === 'new' ? questionForm(null) : ''}
          <ul class="kb-questions">${questions.map(it => `
            <li data-q-text="${esc(`${it.question} ${it.answer}`.toLowerCase())}">${kbEditing === it.q[0] ? questionForm(it) : `
              <div class="kb-q-head"><strong class="bidi-text">${esc(it.question)}</strong>
                <button type="button" class="btn-icon" data-q-edit="${it.q[0]}" aria-label="${esc(tr('Edit', 'عدّل'))}: ${esc(it.question)}" title="${esc(tr('Edit', 'عدّل'))}"><i class="fa-solid fa-pen"></i></button></div>
              <p class="bidi-text">${esc(it.answer)}</p>`}
            </li>`).join('')}</ul>` : `
          <label class="form-label">${esc(tr('Document title', 'عنوان الوثيقة'))}<input class="form-control" id="kb-doc-title" value="${esc(doc.title || '')}"></label>
          ${doc.hint ? `<p class="form-hint">${esc(doc.hint)}</p>` : ''}
          <textarea class="form-control kb-text" id="kb-doc-content" rows="20" dir="auto" aria-label="${esc(tr('Document content', 'محتوى الوثيقة'))}">${esc(doc.content || '')}</textarea>
          <button type="button" class="btn btn-primary" id="kb-doc-save"><i class="fa-solid fa-floppy-disk"></i> ${esc(tr('Save document', 'حفظ الوثيقة'))}</button>`}
      </div>`;
  }

  window.renderKnowledgeFiles = function renderKnowledgeFiles(data) {
    const docs = data.documents || [];
    const special = [
      ['extra', tr('Quick information', 'معلومات سريعة'), tr('Offers and short facts', 'عروض ومعلومات قصيرة')],
      ['prompt', tr('Full instructions', 'التعليمات الكاملة'), tr('What the bot sees, read only', 'اللي بيشوفه البوت، للقراءة فقط')]
    ];
    const known = kbKey === 'new' || special.some(([k]) => k === kbKey) || docs.some(d => String(d.id) === String(kbKey));
    if (!known) kbKey = docs.length ? String(docs[0].id) : 'extra';

    const row = (key, title, sub, off) => `
      <li><button type="button" class="no-i18n ${String(kbKey) === String(key) ? 'active' : ''}" data-kb-key="${esc(key)}" ${String(kbKey) === String(key) ? 'aria-current="true"' : ''}>
        <strong class="bidi-text">${esc(title)}</strong><span>${esc(sub)}${off ? ` · ${esc(tr('not used', 'مش مستخدم'))}` : ''}</span>
      </button></li>`;
    $('kb-file-list').innerHTML = docs.map(d => {
      const n = parseQuestions(d.content, d.is_faq).length;
      return row(d.id, d.title || tr('Document', 'وثيقة'), n ? tr(`${n} questions`, `${n} سؤال`) : tr('Text', 'نص'), d.is_active === false);
    }).join('') + special.map(([k, t, h]) => row(k, t, h)).join('');
    renderKbEditor();
  };

  function selectKb(key) {
    if (!leaveOk()) return;
    kbKey = key;
    kbEditing = null;
    kbDirty = false;
    renderKnowledgeFiles(lastKnowledge || {});
  }
  $('kb-file-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kb-key]');
    if (btn) selectKb(btn.dataset.kbKey);
  });
  $('kb-open-new')?.addEventListener('click', () => { selectKb('new'); $('kb-new-doc-title')?.focus(); });

  const kbBox = $('kb-documents-editor');
  kbBox?.addEventListener('click', async (e) => {
    const doc = kbDoc();
    if (!doc) return;
    const view = e.target.closest('[data-kb-view]');
    const edit = e.target.closest('[data-q-edit]');
    const del = e.target.closest('[data-q-delete]');
    if (view) { if (leaveOk()) { kbView = view.dataset.kbView; kbEditing = null; kbDirty = false; renderKbEditor(); } return; }
    if (edit) { if (leaveOk()) { kbEditing = Number(edit.dataset.qEdit); kbDirty = false; renderKbEditor(); kbBox.querySelector('.kb-q-form textarea')?.focus(); } return; }
    if (e.target.closest('[data-q-new]')) { if (leaveOk()) { kbEditing = 'new'; kbDirty = false; renderKbEditor(); kbBox.querySelector('.kb-q-form input')?.focus(); } return; }
    if (e.target.closest('[data-q-cancel]')) { kbEditing = null; kbDirty = false; renderKbEditor(); return; }
    if (del) {
      const item = parseQuestions(doc.content, doc.is_faq).find(it => it.q[0] === Number(del.dataset.qDelete));
      if (item && confirm(tr(`Delete "${item.question}"? The bot will stop using this answer.`, `حذف «${item.question}»؟ البوت رح يوقف يستخدم هالجواب.`))) {
        await saveDoc(doc.id, { content: removeQuestion(doc.content, item) });
      }
      return;
    }
    const save = e.target.closest('#kb-doc-save');
    if (save) {
      save.disabled = true;
      await saveDoc(doc.id, { title: $('kb-doc-title').value, content: $('kb-doc-content').value });
      save.disabled = false;
    }
  });
  kbBox?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const doc = kbDoc();
    const form = e.target.closest('[data-q-form]');
    if (!doc || !form) return;
    const oneLine = (v) => v.trim().replace(/\s*\n\s*/g, ' ');
    const question = oneLine(form.elements.q.value);
    const answer = form.elements.a.value.trim().replace(/\n\s*\n+/g, '\n');
    if (!question || !answer) return;
    const item = parseQuestions(doc.content, doc.is_faq).find(it => String(it.q[0]) === form.dataset.qForm);
    const content = item
      ? replaceQuestion(doc.content, item, question, answer)
      : `${String(doc.content || '').trimEnd()}\n\nس: ${question}\nج: ${answer}\n`;
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    await saveDoc(doc.id, { content });
    btn.disabled = false;
  });
  kbBox?.addEventListener('input', (e) => {
    if (e.target.id === 'kb-q-search') {
      const q = e.target.value.trim().toLowerCase();
      kbBox.querySelectorAll('.kb-questions > li').forEach(li => { li.hidden = !li.dataset.qText.includes(q); });
      return;
    }
    if (e.target.id !== 'kb-doc-active') kbDirty = true;
  });
  kbBox?.addEventListener('change', async (e) => {
    if (e.target.id !== 'kb-doc-active') return;
    const on = e.target.checked;
    const doc = kbDoc();
    if (!doc) return;
    if (!leaveOk() || !(await saveDoc(doc.id, { is_active: on }))) e.target.checked = !on;
  });

  // The small tester uses the same simulator as "Test the bot".
  let testConvId = null;
  let testBusy = false;
  const testLog = $('kb-test-log');
  const addTestLine = (who, text) => {
    testLog.querySelector('.kb-test-empty')?.remove();
    const p = document.createElement('p');
    p.className = `kb-line ${who} no-i18n bidi-text`;
    p.textContent = text;
    testLog.appendChild(p);
    testLog.scrollTop = testLog.scrollHeight;
    return p;
  };
  $('kb-test-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('kb-test-input').value.trim();
    if (!text || testBusy) return;
    testBusy = true;
    $('kb-test-send').disabled = true;
    $('kb-test-input').value = '';
    addTestLine('customer', text);
    const wait = addTestLine('note', tr('The bot is writing...', 'البوت بيكتب...'));
    try {
      const res = await fetch('/api/simulator/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, conversation_id: testConvId })
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || 'error');
      testConvId = data.conversation?.id || testConvId;
      wait.remove();
      addTestLine(data.reply ? 'bot' : 'note', data.reply || tr('The bot handed this test to an agent, so it stopped replying.', 'البوت حوّل هالتجربة لموظف، فوقف عن الرد.'));
    } catch {
      wait.textContent = tr('The bot could not answer. Try again.', 'البوت ما قدر يجاوب. جرّب مرة ثانية.');
    } finally {
      testBusy = false;
      $('kb-test-send').disabled = false;
    }
  });
  $('kb-test-full')?.addEventListener('click', () => $('btn-open-simulator')?.click());

  window.addEventListener('atlead:langchange', () => {
    if (currentTab === 'home') renderHomeSearch();
  });

  // app.js loads the conversations on start and then draws Home; the customers come from here.
  loadHomeLeads().then(renderHome);
})();
