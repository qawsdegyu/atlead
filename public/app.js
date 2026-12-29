// State
let currentTab = 'home';
let conversations = [];
let activeConvId = null;
let currentLead = null;
let lastSettings = null;
let lastLeads = null;
let lastComments = null;
let lastKnowledge = null;

const tr = (en, ar) => (window.atleadI18n?.lang === 'ar' ? ar : en);
const uiLocale = () => (window.atleadI18n?.lang === 'ar' ? 'ar-JO-u-nu-latn' : 'en-US');

function getInitials(name) {
  const cleaned = String(name || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (!cleaned) return 'C';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

// Collapsible desktop sidebar
const sidebarCollapseBtn = document.getElementById('sidebar-collapse-btn');
if (sidebarCollapseBtn) {
  const syncCollapseTooltip = () => {
    const collapsed = document.body.classList.contains('sidebar-collapsed');
    sidebarCollapseBtn.title = collapsed ? tr('Expand sidebar', 'توسيع القائمة') : tr('Collapse sidebar', 'طي القائمة');
    sidebarCollapseBtn.setAttribute('aria-label', sidebarCollapseBtn.title);
  };
  syncCollapseTooltip();
  sidebarCollapseBtn.addEventListener('click', () => {
    document.body.classList.toggle('sidebar-collapsed');
    localStorage.setItem('atlead_sidebar_collapsed', document.body.classList.contains('sidebar-collapsed') ? '1' : '0');
    syncCollapseTooltip();
  });
  window.addEventListener('atlead:langchange', syncCollapseTooltip);
}

// Color theme toggle (Light low-glare <-> Midnight Dark SaaS)
(function initThemeToggle() {
  const toggle = document.getElementById('theme-toggle');
  const getTheme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

  const syncThemeUI = (theme) => {
    const isDark = theme === 'dark';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', isDark ? '#1A1A1D' : '#FFFFFF');
    const metaBar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (metaBar) metaBar.setAttribute('content', isDark ? 'black-translucent' : 'default');

    if (toggle) {
      toggle.querySelectorAll('.theme-seg').forEach((btn) => {
        const active = btn.dataset.themeChoice === theme;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  };

  const applyTheme = (next) => {
    const theme = next === 'dark' ? 'dark' : 'light';
    if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    localStorage.setItem('atlead_theme', theme);
    syncThemeUI(theme);
    window.dispatchEvent(new CustomEvent('atlead:themechange', { detail: { theme } }));
  };

  syncThemeUI(getTheme());
  if (toggle) {
    toggle.addEventListener('click', (e) => {
      const seg = e.target.closest('.theme-seg');
      if (seg && seg.dataset.themeChoice) {
        const target = seg.dataset.themeChoice;
        applyTheme(target === getTheme() ? (target === 'dark' ? 'light' : 'dark') : target);
      } else {
        applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
      }
    });
  }
})();

// DOM Elements
const conversationList = document.getElementById('conversation-list');
const chatMessages = document.getElementById('chat-messages');
const activeChatName = document.getElementById('active-chat-name');
const activeChatChannel = document.getElementById('active-chat-channel');
const activeChatAvatar = document.getElementById('active-chat-avatar');
const activeChatBadgeArea = document.getElementById('active-chat-badge-area');
const botStatusLabel = document.getElementById('bot-status-label');
const btnToggleBot = document.getElementById('btn-toggle-bot');
const handoffAlertBox = document.getElementById('handoff-alert-box');

// Toast helper
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <i class="fa-solid ${type === 'success' ? 'fa-circle-check' : type === 'error' ? 'fa-triangle-exclamation' : 'fa-circle-info'}"></i>
    <span>${message}</span>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// Navigation Tabs
document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', () => switchTab(item.dataset.tab));
  item.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTab(item.dataset.tab); }
  });
});

function renderTabTitle() {
  const titles = {
    home: tr('Home', 'الرئيسية'),
    inbox: tr('Conversations', 'المحادثات'),
    crm: tr('Customers', 'العملاء'),
    comments: tr('Comments & reels', 'التعليقات والريلز'),
    reels: tr('Comments & reels', 'التعليقات والريلز'),
    forms: tr('Forms', 'النماذج'),
    marketing: tr('Marketing', 'التسويق'),
    knowledge: tr('Bot knowledge', 'معرفة البوت'),
    settings: tr('Settings', 'الإعدادات')
  };
  document.getElementById('current-tab-title').textContent = titles[currentTab] || '';
}

function switchTab(tab) {
  currentTab = tab;
  document.body.classList.remove('nav-open');
  document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
  // Reels live under "Comments & reels" in the menu.
  const navTab = tab === 'reels' ? 'comments' : tab;
  document.querySelector(`.nav-item[data-tab="${navTab}"]`)?.classList.add('active');

  document.querySelectorAll('.view-panel').forEach(panel => panel.classList.remove('active'));
  document.getElementById(`view-${tab}`)?.classList.add('active');

  renderTabTitle();
  document.querySelectorAll('.tabbar .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.getElementById('tab-more')?.classList.toggle('active', ['comments', 'reels', 'forms', 'knowledge', 'settings'].includes(tab));
  document.body.dataset.tab = tab;
  window.scrollTo(0, 0);
  document.querySelector('.main-content')?.scrollTo?.(0, 0);

  if (tab === 'home') window.homeOpen?.();
  if (tab === 'inbox') {
    loadConversations().then(() => {
      if (currentTab === 'inbox' && activeConvId && !isPhone()) selectConversation(activeConvId);
    });
  }
  if (tab === 'crm') loadConversations().then(loadLeads);
  if (tab === 'comments') loadComments();
  if (tab === 'settings') loadSettings();
  if (tab === 'knowledge') loadKnowledge();
  if (tab === 'marketing' && window.mkOpen) window.mkOpen();
  if (tab === 'reels' && window.rlOpen) window.rlOpen();
  if (tab === 'forms' && window.formsOpen) window.formsOpen();
}

// 1. INBOX LOGIC
async function loadConversations(filterChannel) {
  try {
    const res = await fetch('/api/conversations');
    const data = await res.json();
    if (data.success) {
      conversations = data.conversations;
      renderConversationList(filterChannel);
      if (conversations.length > 0 && !activeConvId) {
        selectConversation(conversations[0].id);
      }
    }
  } catch (err) {
    console.error('Error loading conversations:', err);
  }
}

function markRead(conv) {
  conv.unread_count = 0;
  conv.unread = false;
  fetch(`/api/conversations/${encodeURIComponent(conv.id)}/read`, { method: 'POST' }).catch(() => {});
}

// New messages show up (and the unread number updates) while the inbox is open.
setInterval(async () => {
  if (!['inbox', 'home'].includes(currentTab) || document.hidden) return;
  try {
    const data = await fetch('/api/conversations').then(r => r.json());
    if (!data.success) return;
    const before = conversations.find(c => c.id === activeConvId);
    const beforeCount = before?.messages?.length || 0;
    conversations = data.conversations;
    if (currentTab === 'home') { renderConversationList(); window.renderHome?.(); return; }
    const now = conversations.find(c => c.id === activeConvId);
    const chatVisible = !isPhone() || document.querySelector('.inbox-layout')?.classList.contains('chat-open');
    if (now && chatVisible && (now.messages?.length || 0) !== beforeCount) {
      selectConversation(activeConvId, { open: isPhone() });
    } else {
      if (now && chatVisible && Number(now.unread_count) > 0) markRead(now);
      renderConversationList();
    }
  } catch { /* offline: try again next time */ }
}, 15000);

// Conversations whose sale is finished (bought or not), filled when the customers load.
let closedConversations = new Set();
function rememberClosed(leads) {
  closedConversations = new Set(leads.filter(l => ['won', 'lost'].includes(purchaseStatus(l))).map(l => l.conversation_id));
}

// "Test the bot" chats and rehearsal calls (simulator, simulator_call...) are not customers.
const isTestChannel = (channel) => String(channel || '').startsWith('simulator');

// Handed to the team, and nobody has answered or decided yet.
function needsAgent(conv) {
  if (!conv?.handoff_at || closedConversations.has(conv.id) || isTestChannel(conversationChannel(conv))) return false;
  if (['approved', 'rejected'].includes(conv.approval_status)) return false;
  return !['human_reply', 'manual', 'approved_handoff'].includes(conv.pause_reason);
}

function channelName(channel) {
  return {
    whatsapp: tr('WhatsApp', 'واتساب'),
    instagram_dm: tr('Instagram', 'إنستغرام'),
    facebook_messenger: tr('Messenger', 'ماسنجر'),
    simulator: tr('Test chat', 'محادثة تجريبية'),
    phone: tr('Phone', 'هاتف')
  }[isTestChannel(channel) ? 'simulator' : channel] || channel || '';
}

function heatName(cls) {
  return { Hot: tr('Hot', 'ساخن'), Warm: tr('Warm', 'دافئ') }[cls] || tr('Cold', 'بارد');
}

function stageName(stage) {
  const key = String(stage || 'new').trim().toLowerCase().replace(/\s+/g, '_');
  return {
    new: tr('New', 'جديد'),
    prospect: tr('From a form', 'من نموذج'),
    discovery: tr('Discovery', 'استكشاف'),
    qualified: tr('Qualified', 'مؤهّل'),
    hot: tr('Qualified', 'مؤهّل'),
    deal_closing: tr('Ready to close', 'جاهز للإغلاق'),
    deal_agreed: tr('Ready to close', 'جاهز للإغلاق'),
    handed_off: tr('With an agent', 'عند الموظف'),
    won: tr('Purchased', 'اشترى'),
    lost: tr('Did not buy', 'لم يشترِ')
  }[key] || stage;
}

// "10:42" today, otherwise the day.
function formatWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (d.toDateString() === new Date().toDateString()) return formatTime(iso);
  return d.toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short' });
}

function openConversation(id) {
  document.querySelector('.filter-chip.active')?.classList.remove('active');
  document.querySelector('.filter-chip[data-filter="all"]')?.classList.add('active');
  const search = document.getElementById('conv-search');
  if (search) search.value = '';
  activeConvId = id;
  switchTab('inbox');
  selectConversation(id, { open: true });
}

function conversationChannel(conv) {
  return conv?.wa_transport ? 'whatsapp' : conv?.channel;
}

function renderConversationList(filter) {
  const activeFilter = filter || document.querySelector('.filter-chip.active')?.dataset.filter || 'all';
  conversationList.innerHTML = '';
  const searchVal = document.getElementById('conv-search')?.value.toLowerCase() || '';

  // The number = chats with messages not opened yet; it goes away as they are read.
  const unreadChats = conversations.filter(c => (Number(c.unread_count) || 0) > 0).length;
  const navBadge = document.getElementById('nav-inbox-count');
  if (navBadge) {
    navBadge.textContent = String(unreadChats);
    navBadge.style.display = unreadChats > 0 ? '' : 'none';
  }
  const listCount = document.getElementById('conv-list-count');
  if (listCount) {
    listCount.textContent = String(unreadChats);
    listCount.style.display = unreadChats > 0 ? '' : 'none';
    listCount.title = tr(`${unreadChats} unread chats`, `${unreadChats} محادثات غير مقروءة`);
  }

  let filtered = conversations.filter(c => {
    const matchSearch = (c.customer_name || '').toLowerCase().includes(searchVal) ||
                        (c.customer_phone || '').toLowerCase().includes(searchVal);
    if (!matchSearch) return false;
    if (activeFilter === 'all') return true;
    if (activeFilter === 'waiting') return needsAgent(c);
    if (activeFilter === 'deal_closing') return c.lead_stage === 'deal_closing' || c.lead_stage === 'handed_off';
    return conversationChannel(c) === activeFilter;
  });

  if (filtered.length === 0) {
    conversationList.innerHTML = `
      <li class="conv-empty">
        ${escapeHtml(tr('No matching conversations', 'لا توجد محادثات مطابقة'))}
      </li>
    `;
    return;
  }

  filtered.forEach(c => {
    const li = document.createElement('li');
    const unreadCount = Number(c.unread_count) || 0;
    const isUnread = unreadCount > 0 || c.unread === true;
    li.className = `conv-item ${c.id === activeConvId ? 'active' : ''}${isUnread ? ' is-unread' : ''}`;
    li.onclick = () => selectConversation(c.id, { open: true });

    const channelIcon = {
      whatsapp: 'fa-brands fa-whatsapp',
      instagram_dm: 'fa-brands fa-instagram',
      facebook_messenger: 'fa-brands fa-facebook-messenger',
      simulator: 'fa-solid fa-flask',
      phone: 'fa-solid fa-phone'
    }[conversationChannel(c)] || 'fa-solid fa-comments';

    const hasMsgs = c.messages && c.messages.length > 0;
    const lastMsg = hasMsgs
      ? escapeHtml(c.messages[c.messages.length - 1].content)
      : escapeHtml(tr('New conversation', 'محادثة جديدة'));
    const hasName = Boolean(c.customer_name);
    const displayName = escapeHtml(c.customer_name || tr('Potential customer', 'عميل محتمل'));
    const initials = escapeHtml(getInitials(c.customer_name || c.customer_phone || 'C'));
    const isBotOff = c.is_bot_active === false;
    const cls = c.classification || 'Cold';
    const clsClass = cls === 'Hot' ? 'hot' : cls === 'Warm' ? 'warm' : '';

    li.innerHTML = `
      <div class="conv-avatar-wrap">
        <div class="conv-initials no-i18n">${initials}</div>
        <div class="conv-channel-mini ${conversationChannel(c)}"><i class="${channelIcon}"></i></div>
      </div>
      <div class="conv-details">
        <div class="conv-top">
          <div class="conv-name-wrap">
            ${unreadCount > 0 ? `<span class="unread-count-pill no-i18n">${unreadCount}</span>` : isUnread ? '<span class="unread-dot"></span>' : ''}
            <span class="conv-name bidi-text ${hasName ? 'no-i18n' : ''}">${displayName}</span>
          </div>
          <span class="conv-time">${formatWhen(c.last_message_at || c.created_at)}</span>
        </div>
        <div class="conv-preview bidi-text ${hasMsgs ? 'no-i18n' : ''}">${lastMsg}</div>
        <div class="conv-meta">
          <span class="meta-tag ${clsClass} no-i18n">
            <span class="meta-tag-dot"></span>
            ${escapeHtml(heatName(cls))} ${c.interest_score || 20}%
          </span>
          ${isBotOff && c.pause_reason === 'human_reply' ? `
            <span class="meta-tag bot-human">
              <i class="fa-solid fa-user-pen"></i> ${escapeHtml(tr('Agent active', 'موظف يتابع'))}
            </span>
          ` : isBotOff ? `
            <span class="meta-tag bot-handoff">
              <i class="fa-solid fa-hand-holding-hand"></i> ${escapeHtml(tr('Handed to human', 'محول للبشري'))}
            </span>
          ` : `
            <span class="meta-tag bot-on">
              <i class="fa-regular fa-comment-dots"></i> ${escapeHtml(tr('Bot active', 'بوت مفعل'))}
            </span>
          `}
        </div>
      </div>
    `;
    conversationList.appendChild(li);
  });
}

function selectConversation(id, { open = false } = {}) {
  const delBtn = document.getElementById('btn-delete-chat');
  if (delBtn) delBtn.style.display = id ? '' : 'none';
  // On a phone the chat opens full screen only when someone taps a conversation.
  if (open) document.querySelector('.inbox-layout')?.classList.add('chat-open');
  activeConvId = id;
  const conv = conversations.find(c => c.id === id);
  if (!conv) return;
  // Seen on screen (desktop shows the chat; on a phone only when tapped) → mark as read.
  if (currentTab === 'inbox' && (open || !isPhone()) && Number(conv.unread_count) > 0) markRead(conv);

  renderConversationList();

  // Header update
  activeChatName.textContent = conv.customer_name || tr('Potential customer', 'عميل محتمل');
  activeChatName.classList.toggle('no-i18n', Boolean(conv.customer_name));
  activeChatName.classList.add('bidi-text');
  activeChatChannel.classList.add('no-i18n');
  const activeChannel = conversationChannel(conv);
  activeChatChannel.textContent = `${channelName(activeChannel)} · ${conv.customer_phone || conv.customer_handle || conv.external_user_id || ''}`;

  const iconClass = {
    whatsapp: 'fa-brands fa-whatsapp',
    instagram_dm: 'fa-brands fa-instagram',
    facebook_messenger: 'fa-brands fa-facebook-messenger',
    simulator: 'fa-solid fa-flask',
    phone: 'fa-solid fa-phone'
  }[activeChannel] || 'fa-solid fa-comments';

  activeChatAvatar.className = `channel-avatar ${activeChannel}`;
  activeChatAvatar.innerHTML = `<i class="${iconClass}"></i>`;

  // Status Badge
  const isOff = conv.is_bot_active === false;
  const offLabel = botOffLabel(conv);
  const waitingRep = !isOff && !!conv.handoff_at;
  activeChatBadgeArea.innerHTML = isOff
    ? `<span class="badge-pill ${conv.pause_reason === 'human_reply' ? 'warning' : 'danger'}"><i class="fa-solid ${conv.pause_reason === 'human_reply' ? 'fa-user-pen' : 'fa-lock'}"></i> <span class="no-i18n">${escapeHtml(offLabel)}</span></span>`
    : waitingRep
      ? `<span class="badge-pill warning"><i class="fa-solid fa-user-clock"></i> ${escapeHtml(tr('Waiting for sales rep — auto-reply active', 'بانتظار موظف المبيعات — الرد الآلي مستمر'))}</span>`
      : `<span class="badge-pill success"><i class="fa-solid fa-bolt"></i> ${escapeHtml(tr('Bot auto-reply is active', 'الرد الآلي للبوت نشط'))}</span>`;

  // Side Panel
  const toggleCard = document.getElementById('bot-toggle-card');
  if (toggleCard) {
    toggleCard.classList.toggle('active', !isOff);
    toggleCard.classList.toggle('stopped', isOff);
  }
  botStatusLabel.classList.toggle('no-i18n', isOff);
  botStatusLabel.textContent = isOff ? offLabel : tr('On and running', 'مفعل ويعمل');
  btnToggleBot.style.display = '';
  btnToggleBot.className = 'btn btn-secondary';
  btnToggleBot.innerHTML = isOff
    ? `<i class="fa-solid fa-play"></i> <span>${escapeHtml(tr('Let the bot reply again', 'رجّع البوت يرد'))}</span>`
    : `<i class="fa-solid fa-pause"></i> <span>${escapeHtml(tr('Pause the bot, I will reply', 'وقّف البوت واستلم أنا'))}</span>`;
  const composerHint = document.getElementById('composer-hint');
  if (composerHint) {
    const stopsAlone = document.getElementById('bot-pause-on-human')?.checked !== false;
    composerHint.textContent = isOff
      ? tr('You have this conversation. The bot is paused.', 'أنت ماسك المحادثة، والبوت واقف.')
      : stopsAlone
        ? tr('The bot is replying here. If you write, it pauses by itself.', 'البوت بيرد هون. إذا كتبت رسالة، بيوقف لحاله.')
        : tr('The bot is replying here.', 'البوت بيرد هون.');
  }
  handoffAlertBox.style.display = isOff || waitingRep ? 'block' : 'none';
  if (waitingRep) {
    handoffAlertBox.innerHTML = `<i class="fa-solid fa-user-clock"></i> ${escapeHtml(tr(
      'Customer is ready and handed to the sales team. Auto-reply keeps answering until an agent replies, then stops automatically.',
      'العميل جاهز وتم تحويله إلى موظف المبيعات. يواصل الرد الآلي الإجابة عن أسئلته إلى أن يرد الموظف، ثم يتوقف تلقائياً.'
    ))}${conv.assigned_to_name ? `<br>${escapeHtml(tr('Assigned agent:', 'الموظف المسؤول:'))} <b class="no-i18n">${escapeHtml(conv.assigned_to_name)}</b>` : ''}${conv.handoff_reason ? `<br>${escapeHtml(tr('Reason:', 'السبب:'))} <span class="no-i18n">${escapeHtml(conv.handoff_reason)}</span>` : ''}`;
  }
  if (isOff) {
    handoffAlertBox.innerHTML = conv.pause_reason === 'human_reply'
      ? `<i class="fa-solid fa-user-pen"></i> ${escapeHtml(tr('An agent replied to this customer', 'موظف رد على هذا العميل'))}${conv.pause_source ? ` (<span class="no-i18n">${escapeHtml(conv.pause_source)}</span>)` : ''}${escapeHtml(tr(', so the bot paused to avoid interrupting.', '، فتوقف البوت حتى لا يتدخل في المحادثة.'))}${conv.bot_paused_until ? ` ${escapeHtml(tr('Auto-resumes after the pause period.', 'يعود للرد بعد انتهاء المدة.'))}` : ` ${escapeHtml(tr('Click "Resume bot" when you are done.', 'اضغط "إعادة تفعيل البوت" عند انتهائها.'))}`}`
      : conv.pause_reason === 'manual'
        ? `<i class="fa-solid fa-pause"></i> ${escapeHtml(tr('The bot was paused manually for this customer.', 'تم إيقاف البوت يدوياً لهذا العميل.'))}`
        : `<i class="fa-solid fa-bell"></i> ${escapeHtml(tr('The customer reached the buying stage and was handed to staff; the bot will not reply.', 'وصل العميل إلى مرحلة الشراء وحُوّل إلى الموظف، ولن يرد عليه البوت.'))}${conv.assigned_to_name ? `<br>${escapeHtml(tr('Assigned agent:', 'الموظف المسؤول:'))} <b class="no-i18n">${escapeHtml(conv.assigned_to_name)}</b>` : ''}${conv.handoff_reason ? `<br>${escapeHtml(tr('Reason:', 'السبب:'))} <span class="no-i18n">${escapeHtml(conv.handoff_reason)}</span>` : ''}`;
  }
  renderApprovalCard(conv);

  document.getElementById('side-lead-stage').classList.add('no-i18n');
  document.getElementById('side-lead-stage').textContent = stageName(conv.lead_stage);
  document.getElementById('side-lead-phone').textContent = conv.customer_phone || conv.customer_handle || '-';
  const clsEl = document.getElementById('side-lead-class');
  const clsVal = conv.classification || 'Cold';
  clsEl.className = `badge-pill no-i18n ${clsVal === 'Hot' ? 'danger' : clsVal === 'Warm' ? 'warning' : 'info'}`;
  clsEl.textContent = heatName(clsVal);
  document.getElementById('side-lead-score').textContent = `${conv.interest_score || 20}%`;
  document.getElementById('side-score-bar').style.width = `${conv.interest_score || 20}%`;

  const probEl = document.getElementById('side-lead-problem');
  probEl.classList.toggle('no-i18n', Boolean(conv.identified_problem));
  probEl.textContent = conv.identified_problem || tr('Not set yet', 'لم تحدد بعد');

  const solEl = document.getElementById('side-lead-solution');
  solEl.classList.toggle('no-i18n', Boolean(conv.proposed_solution));
  solEl.textContent = conv.proposed_solution || tr('Not set yet', 'لم يحدد بعد');

  renderAiCall(conv);
  const apptBox = document.getElementById('side-lead-appointment-box');
  if (apptBox && !conv.appointment_at && conv.requested_meeting_time) {
    apptBox.style.display = '';
    document.getElementById('side-lead-appointment').innerHTML = `${escapeHtml(tr('Requested time (needs confirmation):', 'الوقت المطلوب (يحتاج تأكيد):'))} <span class="no-i18n">${escapeHtml(conv.requested_meeting_time)}</span>`;
  } else if (apptBox) {
    apptBox.style.display = conv.appointment_at ? '' : 'none';
    if (conv.appointment_at) {
      document.getElementById('side-lead-appointment').innerHTML = `<span class="no-i18n">${escapeHtml(conv.appointment_label || new Date(conv.appointment_at).toLocaleString(uiLocale()))}</span>`
        + (conv.appointment_link ? ` — <a href="${escapeHtml(conv.appointment_link)}" target="_blank" rel="noopener">${escapeHtml(tr('Meeting link', 'رابط الاجتماع'))}</a>` : '');
    }
  }

  // Render Messages
  renderMessages(conv.messages || []);
}

function formatSafeLinks(text) {
  return escapeHtml(String(text || '')).replace(/(https?:\/\/[^\s<]+|\/call\/[A-Za-z0-9_-]+)/g, url =>
    `<a href="${url}" target="_blank" rel="noopener" style="color: var(--primary); text-decoration: underline;">${url}</a>`
  );
}

function renderAgentTraceHtml(trace) {
  if (!trace || !Array.isArray(trace.steps) || !trace.steps.length) return '';
  const tools = Array.isArray(trace.tools_used) && trace.tools_used.length ? trace.tools_used.join(', ') : '-';
  const items = trace.steps.map(s =>
    `<li><code>${escapeHtml(s.tool || s.action || 'step')}</code> ${escapeHtml(s.summary || s.thought || '')}</li>`
  ).join('');
  return `<details class="msg-trace no-i18n"><summary>${escapeHtml(tr('Agent trace', 'خطوات الوكيل'))} · ${trace.steps.length} · ${escapeHtml(tools)}</summary><ol class="msg-trace-steps">${items}</ol></details>`;
}

function renderApprovalCard(conv) {
  const card = document.getElementById('human-approval-card');
  if (!card) return;
  const status = conv?.approval_status || (conv?.handoff_at ? 'pending' : null);
  if (!conv || !status) {
    card.style.display = 'none';
    return;
  }
  card.style.display = 'grid';
  card.classList.remove('is-approved', 'is-rejected');
  const titleEl = document.getElementById('human-approval-title');
  const descEl = document.getElementById('human-approval-desc');
  const actionsEl = document.getElementById('human-approval-actions');

  if (status === 'approved') {
    card.classList.add('is-approved');
    titleEl.textContent = tr('Human approval confirmed', 'تمت الموافقة البشرية وتأكيد التحويل');
    descEl.innerHTML = `<span class="no-i18n">${escapeHtml(conv.approval_by || 'Manager')}</span>`
      + (conv.approval_at ? ` · ${escapeHtml(formatTime(conv.approval_at))}` : '');
    actionsEl.style.display = 'none';
  } else if (status === 'rejected') {
    card.classList.add('is-rejected');
    titleEl.textContent = tr('Handoff rejected — returned to bot', 'تم رفض التحويل وإعادة المحادثة للمتابعة الآلية');
    descEl.innerHTML = conv.approval_at ? escapeHtml(formatTime(conv.approval_at)) : '';
    actionsEl.style.display = 'none';
  } else {
    titleEl.textContent = tr('Human approval gate', 'بوابة الموافقة البشرية');
    descEl.textContent = tr('Awaiting human approval for sales handoff', 'بانتظار موافقة الموظف على التحويل أو الحجز');
    actionsEl.style.display = 'flex';
  }
}

async function resolveConversationApproval(convId, decision) {
  if (!convId) return;
  const actor = document.getElementById('rep-name-badge')?.textContent?.trim() || 'Sales Manager';
  try {
    const res = await fetch(`/api/conversations/${encodeURIComponent(convId)}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, actor })
    });
    const data = await res.json();
    if (!data.success) {
      showToast(data.message || tr('Approval request failed', 'تعذّر تنفيذ قرار الموافقة'), 'error');
      return null;
    }
    showToast(data.message, decision === 'approved' ? 'success' : 'info');
    await loadConversations();
    if (activeConvId === convId) selectConversation(convId);
    if (currentTab === 'crm') loadLeads();
    return data;
  } catch {
    showToast(tr('Approval request failed', 'تعذّر تنفيذ قرار الموافقة'), 'error');
    return null;
  }
}

function renderMessages(messages) {
  chatMessages.innerHTML = '';
  if (messages.length === 0) {
    chatMessages.innerHTML = `
      <div class="chat-empty-state">
        <div class="chat-empty-icon"><i class="fa-regular fa-comment-dots"></i></div>
        <p>${escapeHtml(tr('No messages in this conversation yet', 'لا توجد رسائل سابقة في هذه المحادثة'))}</p>
      </div>`;
    return;
  }

  messages.forEach(m => {
    const row = document.createElement('div');
    row.className = `msg-row ${m.sender}`;

    let contentHtml = `<span class="msg-text no-i18n bidi-text">${formatSafeLinks(m.content)}</span>`;

    if (m.media_type === 'image' && m.media_url) {
      contentHtml = `<a href="${escapeHtml(m.media_url)}" target="_blank" rel="noopener"><img class="msg-media-img" src="${escapeHtml(m.media_url)}" alt="${escapeHtml(tr('Image', 'صورة'))}"></a><span class="msg-text no-i18n bidi-text">${formatSafeLinks(m.content)}</span>`;
    }

    if (m.is_voice) {
      contentHtml = `
        <div class="voice-badge">
          <i class="fa-solid fa-microphone"></i> ${escapeHtml(tr('Voice note', 'رسالة صوتية'))}
        </div>
        ${m.media_url ? `<audio controls src="${escapeHtml(m.media_url)}" style="width: 100%; height: 32px; margin-bottom: 6px;"></audio>` : ''}
        <div class="msg-voice-transcript no-i18n bidi-text">
          "${escapeHtml(m.voice_transcript || m.content)}"
        </div>
      `;
    }

    const senderLabel = m.sender === 'customer'
      ? tr('Customer', 'العميل')
      : m.sender === 'bot'
        ? tr('atlead AI assistant', 'مساعد atlead الذكي')
        : tr('Human agent', 'الموظف البشري');

    let quoteHtml = '';
    if (m.reply_to_content) {
      const qLabel = m.reply_to_sender === 'customer' ? tr('Customer', 'العميل')
        : m.reply_to_sender === 'comment' ? tr('Comment', 'تعليق')
        : m.reply_to_sender === 'bot' ? tr('Bot', 'البوت')
        : tr('Agent', 'الموظف');
      quoteHtml = `<div class="msg-quote"><span class="msg-quote-author">${escapeHtml(qLabel)}</span><span class="no-i18n bidi-text">${escapeHtml(String(m.reply_to_content).slice(0, 160))}</span></div>`;
    }
    const statusIcon = m.delivery_status === 'failed'
      ? ` <i class="fa-solid fa-circle-exclamation" title="${escapeHtml(tr('Failed to send to the platform', 'فشل الإرسال للمنصة'))}" style="color:var(--status-danger-ink)"></i>`
      : m.delivery_status === 'simulated'
        ? ` <i class="fa-solid fa-flask" title="${escapeHtml(tr('Simulated — channel not connected', 'محاكاة — القناة غير مربوطة'))}" style="color:var(--status-warning-ink)"></i>`
        : '';
    const traceHtml = m.sender === 'bot' ? renderAgentTraceHtml(m.agent_trace) : '';

    row.innerHTML = `
      <div class="msg-bubble">
        ${quoteHtml}
        ${contentHtml}
        ${traceHtml}
      </div>
      <div class="msg-info">
        <span>${escapeHtml(senderLabel)}</span>
        <span>•</span>
        <span>${formatTime(m.created_at)}</span>${statusIcon}
      </div>
    `;
    chatMessages.appendChild(row);
  });

  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// Toggle Bot active/pause on active conversation
btnToggleBot.addEventListener('click', async () => {
  if (!activeConvId) return;
  const conv = conversations.find(c => c.id === activeConvId);
  if (!conv) return;

  const newStatus = !conv.is_bot_active;
  try {
    const res = await fetch(`/api/conversations/${activeConvId}/toggle-bot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: newStatus })
    });
    const data = await res.json();
    if (data.success) {
      conv.is_bot_active = newStatus;
      showToast(data.message, newStatus ? 'success' : 'info');
      selectConversation(activeConvId);
    }
  } catch (err) {
    showToast(tr('Error while switching the bot state', 'حدث خطأ أثناء تبديل حالة البوت'), 'error');
  }
});

// Manual reply form
document.getElementById('manual-reply-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('manual-reply-text');
  const text = input.value.trim();
  if (!text || !activeConvId) return;

  try {
    const res = await fetch(`/api/conversations/${activeConvId}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    });
    const data = await res.json();
    if (data.success) {
      input.value = '';
      const conv = conversations.find(c => c.id === activeConvId);
      if (conv) {
        if (!conv.messages) conv.messages = [];
        conv.messages.push(data.data);
        renderMessages(conv.messages);
      }
      showToast(tr('Reply sent!', 'تم إرسال الرد بنجاح!'), 'success');
      // The bot may have paused itself: show the new state right away.
      const repliedTo = activeConvId;
      await loadConversations();
      if (activeConvId === repliedTo) selectConversation(repliedTo);
    }
  } catch (err) {
    showToast(tr('Failed to send the manual reply', 'فشل إرسال الرد اليدوي'), 'error');
  }
});

// Filter row: swipe on a phone, drag with the mouse or scroll the wheel on a computer.
document.querySelectorAll('.filter-tags').forEach(row => {
  let startX = 0, startScroll = 0, down = false, moved = false;
  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') return; // touch already scrolls natively
    down = true; moved = false; startX = e.clientX; startScroll = row.scrollLeft;
  });
  window.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > 4) { moved = true; row.classList.add('dragging'); }
    row.scrollLeft = startScroll - dx;
  });
  window.addEventListener('pointerup', () => { down = false; row.classList.remove('dragging'); });
  // A drag is not a click on the chip under the mouse.
  row.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
  row.addEventListener('wheel', (e) => {
    if (row.scrollWidth <= row.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    row.scrollLeft += document.documentElement.dir === 'rtl' ? -e.deltaY : e.deltaY;
  }, { passive: false });
  const edges = () => {
    const max = row.scrollWidth - row.clientWidth;
    const pos = Math.abs(row.scrollLeft);
    row.classList.toggle('more-start', pos > 2);
    row.classList.toggle('more-end', max - pos > 2);
  };
  row.addEventListener('scroll', edges, { passive: true });
  window.addEventListener('resize', edges);
  window.addEventListener('atlead:langchange', () => setTimeout(edges, 50));
  setTimeout(edges, 300);
});

// Filters
document.querySelectorAll('.filter-chip').forEach(chip => {
  chip.addEventListener('click', () => {
    chip.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    document.querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
    renderConversationList(chip.dataset.filter);
  });
});

document.getElementById('conv-search')?.addEventListener('input', () => {
  const activeFilter = document.querySelector('.filter-chip.active')?.dataset.filter || 'all';
  renderConversationList(activeFilter);
});

// 2. CRM & LEADS
let crmTeam = [];
async function loadLeads() {
  try {
    try { crmTeam = (await (await fetch('/api/team')).json()).team || []; } catch (e) { crmTeam = []; }
    const res = await fetch('/api/leads');
    const data = await res.json();
    if (data.success) {
      renderLeadsTable(data.leads);
    }
  } catch (err) {
    console.error('Error loading leads:', err);
  }
}

function purchaseStatus(l) {
  return l.purchase_status || (l.deal_status === 'won' ? 'won' : l.deal_status === 'lost' ? 'lost' : (l.deal_status === 'agreed' || l.deal_status === 'handed_off') ? 'pending_human' : 'not_purchased');
}

// Which column of the stages board a customer sits in.
function leadColumn(l) {
  const status = purchaseStatus(l);
  if (status === 'won' || status === 'lost') return status;
  const stage = String(l.lead_stage || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (status === 'pending_human' || ['deal_closing', 'deal_agreed', 'handed_off'].includes(stage)) return 'pending_human';
  return ['qualified', 'hot'].includes(stage) ? 'qualified' : 'discovery';
}

function leadColumnName(col) {
  return {
    discovery: tr('Discovery', 'استكشاف'),
    qualified: tr('Qualified', 'مؤهّل'),
    pending_human: tr('Waiting for an agent', 'بانتظار الموظف'),
    won: tr('Purchased', 'اشترى'),
    lost: tr('Did not buy', 'لم يشترِ')
  }[col];
}

function leadPaid(l) {
  return (l.payments || []).reduce((sum, p) => sum + p.amount, 0);
}

function formatMoney(amount) {
  const n = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(amount);
  return tr(`${n} JOD`, `${n} د.أ`);
}

// "2026-12-29" is a plain day: read it as local, or it moves a day west of Greenwich.
function formatDay(day) {
  return new Date(`${day}T00:00`).toLocaleDateString(uiLocale(), { day: 'numeric', month: 'long', year: 'numeric' });
}

function leadLastContact(l) {
  const conv = conversations.find(c => c.id === l.conversation_id);
  return conv?.last_message_at || l.updated_at || l.created_at;
}

const openLeadRows = new Set();

function renderLeadsTable(leads) {
  lastLeads = leads;
  rememberClosed(leads);
  const tbody = document.getElementById('crm-leads-table-body');
  tbody.innerHTML = '';

  const needle = (document.getElementById('crm-search')?.value || '').trim().toLowerCase();
  const shown = needle
    ? leads.filter(l => [l.name, l.phone, l.customer_handle].some(v => String(v || '').toLowerCase().includes(needle)))
    : leads;
  window.renderCrmBoard?.(shown);

  if (shown.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty">${escapeHtml(needle ? tr('No customer matches this search', 'ما في عميل بهالاسم أو الرقم') : tr('No registered customers yet', 'لا يوجد عملاء مسجلين بعد'))}</td></tr>`;
    return;
  }

  const purchaseOptions = [
    ['not_purchased', tr('Not purchased yet', 'لم يشترِ بعد')],
    ['pending_human', tr('Waiting for agent', 'بانتظار الموظف')],
    ['won', tr('Purchased', 'اشترى')],
    ['lost', tr('Did not buy', 'لم يشترِ')]
  ];
  const text = (v) => `<p class="${v ? 'no-i18n' : ''} bidi-text">${escapeHtml(v || tr('Not set yet', 'لم تحدد بعد'))}</p>`;

  shown.forEach(l => {
    const id = escapeHtml(l.id);
    const prob = Math.max(0, Math.min(100, Number(l.buying_probability) || 0));
    const col = leadColumn(l);
    const problem = l.customer_requests || l.identified_problem;
    const contact = l.phone || l.customer_handle;
    const isOpen = openLeadRows.has(l.id);

    const row = document.createElement('tr');
    row.innerHTML = `
      <td>
        <div class="cell-person">
          <div>
            <strong class="bidi-text ${l.name ? 'no-i18n' : ''}">${escapeHtml(l.name || tr('Potential customer', 'عميل محتمل'))}</strong>
            <div class="person-sub no-i18n"><span class="ch-dot ${escapeHtml(l.channel || '')}">${escapeHtml(channelName(l.channel))}</span><span dir="${contact ? 'auto' : 'inherit'}">${escapeHtml(contact || tr('Not recorded', 'غير مسجل'))}</span></div>
          </div>
        </div>
      </td>
      <td><span class="tag tag-${col} no-i18n">${escapeHtml(leadColumnName(col))}</span>${leadPaid(l) ? `<div class="cell-paid num no-i18n">${escapeHtml(formatMoney(leadPaid(l)))}</div>` : ''}</td>
      <td><div class="cell-prob"><div class="progress-bar-bg"><div class="progress-bar-fill ${prob >= 75 ? 'is-hot' : ''}" style="width: ${prob}%;"></div></div><span class="num">${prob}%</span></div></td>
      <td class="cell-problem"><span class="bidi-text ${problem ? 'no-i18n' : ''}" title="${escapeHtml(problem || '')}">${escapeHtml(problem || tr('Not set yet', 'لم تحدد بعد'))}</span></td>
      <td>
        ${crmTeam.length ? `<select class="form-control assign-select" data-lead="${id}" aria-label="${escapeHtml(tr('Agent', 'الموظف'))}">
          <option value="" class="${l.assigned_to_name ? 'no-i18n' : ''}">${l.assigned_to_name ? escapeHtml(l.assigned_to_name) : escapeHtml(tr('— unassigned —', '— غير مُسند —'))}</option>
          ${crmTeam.filter(m => m.name !== l.assigned_to_name).map(m => `<option value="${escapeHtml(m.id)}" class="no-i18n">${escapeHtml(m.name)}</option>`).join('')}
        </select>` : `<span class="${l.assigned_to_name ? 'no-i18n' : ''}">${escapeHtml(l.assigned_to_name || tr('Not assigned', 'غير محدد'))}</span>`}
      </td>
      <td class="no-i18n">${escapeHtml(formatWhen(leadLastContact(l)))}</td>
      <td>
        <div class="cell-actions">
          ${l.conversation_id ? `<button type="button" class="btn-link" data-open-conv="${escapeHtml(l.conversation_id)}">${escapeHtml(tr('Open', 'افتح'))}</button>` : ''}
          <button type="button" class="btn-icon" data-lead-more="${id}" aria-expanded="${isOpen}" title="${escapeHtml(tr('More details', 'تفاصيل أكثر'))}" aria-label="${escapeHtml(tr('More details', 'تفاصيل أكثر'))}"><i class="fa-solid fa-chevron-down"></i></button>
        </div>
      </td>
    `;
    tbody.appendChild(row);

    const details = document.createElement('tr');
    details.className = 'lead-details';
    details.hidden = !isOpen;
    details.innerHTML = `
      <td colspan="7">
        <div class="lead-details-grid">
          <div><small>${escapeHtml(tr('Summary', 'الملخص'))}</small>${text(l.customer_summary)}</div>
          <div><small>${escapeHtml(tr('Proposed solution', 'الحل المقترح'))}</small>${text(l.proposed_solution)}</div>
          <div>
            <small>${escapeHtml(tr('Purchase status', 'حالة الشراء'))}</small>
            <select class="form-control purchase-select" data-lead="${id}" aria-label="${escapeHtml(tr('Purchase status', 'حالة الشراء'))}">
              ${purchaseOptions.map(([v, t]) => `<option value="${v}" ${v === purchaseStatus(l) ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
            <p class="form-hint">${escapeHtml(l.google_sheet_synced ? tr('Saved in Google Sheet', 'محفوظ في Google Sheet') : tr('Not in Google Sheet yet', 'لسا مش في Google Sheet'))}${l.human_notified_at ? ` · ${escapeHtml(tr('Agent notified', 'تم إبلاغ الموظف'))}` : ''}</p>
          </div>
          <div>
            <small>${escapeHtml(tr('Payments', 'الدفعات'))}</small>
            <ul class="pay-list no-i18n">${(l.payments || []).map(p => `
              <li><span class="num">${escapeHtml(formatMoney(p.amount))}</span><span>${escapeHtml(formatDay(p.paid_at))}</span>
                <button type="button" class="btn-link" data-del-payment="${escapeHtml(p.id)}" data-lead="${id}" data-label="${escapeHtml(formatMoney(p.amount))}">${escapeHtml(tr('Delete', 'حذف'))}</button></li>`).join('') || `<li>${escapeHtml(tr('No payments recorded', 'ما في دفعات مسجلة'))}</li>`}</ul>
            <button type="button" class="btn btn-secondary btn-sm" data-add-payment="${id}">${escapeHtml(tr('Record a payment', 'سجّل دفعة'))}</button>
          </div>
          <div class="lead-details-actions">
            <button type="button" class="btn btn-secondary btn-sm" onclick="syncLeadToSheet('${id}')"><i class="fa-solid fa-cloud-arrow-up"></i> <span>${escapeHtml(tr('Send to Google Sheet', 'رحّل لـ Google Sheet'))}</span></button>
            <button type="button" class="btn btn-secondary btn-sm" onclick="notifyLead('${id}')"><i class="fa-solid fa-envelope"></i> <span>${escapeHtml(tr('Email the agent', 'ابعت إيميل للموظف'))}</span></button>
            <button type="button" class="btn btn-secondary btn-sm btn-danger-ghost" data-del-lead="${id}" data-name="${escapeHtml(l.name || '')}"><i class="fa-solid fa-trash"></i> <span>${escapeHtml(tr('Delete customer', 'حذف العميل'))}</span></button>
          </div>
        </div>
      </td>
    `;
    tbody.appendChild(details);
  });

  tbody.querySelectorAll('[data-lead-more]').forEach(btn => btn.addEventListener('click', () => {
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    btn.closest('tr').nextElementSibling.hidden = !open;
    if (open) openLeadRows.add(btn.dataset.leadMore); else openLeadRows.delete(btn.dataset.leadMore);
  }));
  tbody.querySelectorAll('[data-open-conv]').forEach(btn => btn.addEventListener('click', () => openConversation(btn.dataset.openConv)));

  tbody.querySelectorAll('[data-del-lead]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm(tr(`Delete customer "${btn.dataset.name}" and their conversation permanently? This cannot be undone.`, `حذف العميل «${btn.dataset.name}» ومحادثته نهائياً؟ لا يمكن التراجع عن الحذف.`))) return;
      await deleteItem(`/api/leads/${encodeURIComponent(btn.dataset.delLead)}`);
      if (activeConvId && !conversations.some(c => c.id === activeConvId)) activeConvId = null;
      loadLeads(); loadConversations();
    });
  });

  tbody.querySelectorAll('.assign-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      if (!sel.value) return;
      const res = await fetch(`/api/leads/${encodeURIComponent(sel.dataset.lead)}/assign`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rep_id: sel.value })
      });
      const data = await res.json();
      showToast(data.message, data.success ? 'success' : 'error');
      loadLeads();
    });
  });

  tbody.querySelectorAll('.purchase-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      const res = await fetch(`/api/leads/${encodeURIComponent(sel.dataset.lead)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purchase_status: sel.value })
      });
      const data = await res.json();
      showToast(data.message, data.success ? 'success' : 'error');
      await loadLeads();
      // Just bought: ask how much right away, so the income on Home is right.
      const lead = lastLeads?.find(l => l.id === sel.dataset.lead);
      if (data.success && sel.value === 'won' && lead && !leadPaid(lead)) window.openPayment?.(lead.id);
    });
  });

  tbody.querySelectorAll('[data-add-payment]').forEach(btn => btn.addEventListener('click', () => window.openPayment?.(btn.dataset.addPayment)));
  tbody.querySelectorAll('[data-del-payment]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm(tr(`Delete the payment of ${btn.dataset.label}?`, `حذف دفعة ${btn.dataset.label}؟`))) return;
    await deleteItem(`/api/leads/${encodeURIComponent(btn.dataset.lead)}/payments/${encodeURIComponent(btn.dataset.delPayment)}`);
    loadLeads();
  }));
}

async function syncLeadToSheet(leadId) {
  try {
    showToast(tr('Pushing to Google Sheets...', 'جاري الترحيل إلى Google Sheets...'), 'info');
    const res = await fetch(`/api/leads/${leadId}/sync-sheet`, { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      showToast(data.message, 'success');
      loadLeads();
    } else {
      showToast(data.message, 'error');
    }
  } catch (err) {
    showToast(tr('Failed to push to Google Sheets', 'فشل الترحيل إلى جوجل شيت'), 'error');
  }
}

// Sync all
document.getElementById('btn-sync-all-sheets')?.addEventListener('click', async () => {
  showToast(tr('Syncing all customers to Google Sheets...', 'جاري مزامنة كل العملاء مع Google Sheets...'), 'info');
  const res = await fetch('/api/leads/sync-all', { method: 'POST' });
  const data = await res.json();
  showToast(data.message, data.success ? 'success' : 'error');
  loadLeads();
});

async function loadComments() {
  try {
    const res = await fetch('/api/comments');
    const data = await res.json();
    if (data.success) {
      renderCommentsTable(data.comments);
    }
  } catch (err) {
    console.error('Error comments:', err);
  }
}

function renderCommentsTable(comments) {
  lastComments = comments;
  const tbody = document.getElementById('comments-table-body');
  tbody.innerHTML = '';

  if (comments.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 30px;">${escapeHtml(tr('No recorded comments yet', 'لا توجد تعليقات مسجلة بعد'))}</td></tr>`;
    return;
  }

  comments.forEach(c => {
    const trRow = document.createElement('tr');
    trRow.innerHTML = `
      <td>
        <span class="badge-pill ${c.platform === 'facebook' ? 'info' : 'warning'} no-i18n" style="font-size: 13px;">
          <i class="fa-brands fa-${escapeHtml(c.platform)}"></i> ${escapeHtml(c.platform)}
        </span>
      </td>
      <td><strong class="bidi-text ${c.user_name ? 'no-i18n' : ''}">${escapeHtml(c.user_name || tr('Follower', 'متابع'))}</strong></td>
      <td class="no-i18n bidi-text" style="max-width: 200px;">"${escapeHtml(c.comment_text)}"</td>
      <td>
        <span class="badge-pill ${c.is_interested ? 'danger' : 'info'}" style="font-size: 13px;">
          ${escapeHtml(c.is_interested ? tr('Interested / inquiry', 'مهتم بالشراء / استفسار') : tr('General engagement', 'تفاعل عام'))}
        </span>
      </td>
      <td style="max-width: 220px; color: var(--text-primary);">${
        c.status === 'pending'
          ? escapeHtml(tr('Waiting to reply...', 'بانتظار الرد...'))
          : c.status === 'skipped'
            ? escapeHtml(tr('Handed to agent — bot did not reply', 'محوّل إلى موظف — لم يرد البوت'))
            : `<span class="no-i18n bidi-text">${escapeHtml(c.bot_reply_text || '-')}</span>`
      }</td>
      <td>
        ${c.dm_triggered ? `
          <span class="badge-pill success" style="font-size: 13px;"><i class="fa-solid fa-paper-plane"></i> ${escapeHtml(tr('DM sent', 'تم إرسال DM خاص'))}</span>
          ${c.dm_text ? `<div class="no-i18n bidi-text" style="font-size: 13px; color: var(--text-secondary); margin-top: 4px; max-width: 250px;">"${escapeHtml(c.dm_text)}"</div>` : ''}
        ` : `
          <span style="color: var(--text-muted); font-size: 13px;">${escapeHtml(tr('Not needed', 'غير مطلوب'))}</span>
        `}
      </td>
      <td style="font-size: 13px; color: var(--text-muted);">${formatTime(c.created_at)}</td>
      <td><button class="btn btn-secondary btn-sm btn-danger-ghost" data-del-comment="${escapeHtml(c.comment_id)}" title="${escapeHtml(tr('Delete comment', 'حذف التعليق'))}"><i class="fa-solid fa-trash"></i></button></td>
    `;
    tbody.appendChild(trRow);
  });
}

// Simulate comment button
document.getElementById('btn-simulate-comment-modal')?.addEventListener('click', async () => {
  const text = prompt(
    tr('Enter the comment text to simulate on Facebook or Instagram:', 'أدخل نص التعليق الذي ترغب بمحاكاته على فيسبوك أو إنستغرام:'),
    'كم سعر النظام لو سمحت وبدي تفاصيل؟'
  );
  if (!text) return;

  try {
    showToast(tr('Analysing the comment and sending the reply and DM...', 'جاري فحص التعليق وتطبيق الرد والرسالة الخاصة...'), 'info');
    const res = await fetch('/api/comments/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, platform: 'facebook', user_name: tr('Test customer', 'عميل تجريبي') })
    });
    const data = await res.json();
    if (data.success) {
      showToast(tr(`Comment received — bot will reply in ${data.delay_seconds ?? 10}s`, `تم استلام التعليق، وسيرد البوت بعد ${data.delay_seconds ?? 10} ثواني`), 'success');
      loadComments();
      setTimeout(loadComments, ((data.delay_seconds ?? 10) + 4) * 1000);
    }
  } catch (err) {
    showToast(tr('Comment simulation failed', 'فشل محاكاة التعليق'), 'error');
  }
});

// 5. KNOWLEDGE BASE TAB
function renderKnowledge(data) {
  lastKnowledge = data;
  window.renderKnowledgeFiles?.(data);
  document.getElementById('kb-system-prompt-preview').value = data.system_prompt || '';
  const extra = document.getElementById('kb-extra-text');
  if (extra) extra.value = data.extra_text || '';
  const status = document.getElementById('kb-docs-status');
  if (status) {
    const docSummary = (data.documents || [])
      .map(d => `${d.title} (${Number(d.chars || 0).toLocaleString()} ${tr('chars', 'حرف')})`)
      .join(' • ');
    status.classList.add('no-i18n');
    status.textContent = tr(
      `Loaded from Supabase: ${docSummary} • ${data.faq_count} verified FAQs`,
      `محمّل من Supabase: ${docSummary} • ${data.faq_count} سؤال شائع بأجوبة معتمدة`
    );
  }
}

async function loadKnowledge() {
  try {
    const res = await fetch('/api/knowledge');
    const data = await res.json();
    if (data.success) renderKnowledge(data);
  } catch (err) {
    console.error('Error kb:', err);
  }
}

document.getElementById('kb-new-doc-save')?.addEventListener('click', async () => {
  const btn = document.getElementById('kb-new-doc-save');
  const title = document.getElementById('kb-new-doc-title').value.trim();
  const content = document.getElementById('kb-new-doc-content').value.trim();
  if (!title || !content) return showToast(tr('Enter a title and content', 'اكتب عنوان ومحتوى للوثيقة'), 'error');
  btn.disabled = true;
  try {
    const res = await fetch('/api/knowledge/docs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, content })
    });
    const data = await res.json();
    showToast(data.message || (data.success ? tr('Added', 'تمت الإضافة') : tr('Add failed', 'فشلت الإضافة')), data.success ? 'success' : 'error');
    if (data.success) {
      document.getElementById('kb-new-doc-title').value = '';
      document.getElementById('kb-new-doc-content').value = '';
      loadKnowledge();
    }
  } catch (err) {
    showToast(tr('Add failed: ', 'فشلت الإضافة: ') + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('kb-extra-save')?.addEventListener('click', async () => {
  const btn = document.getElementById('kb-extra-save');
  btn.disabled = true;
  try {
    const res = await fetch('/api/knowledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extra_text: document.getElementById('kb-extra-text').value })
    });
    const data = await res.json();
    showToast(data.message || (data.success ? tr('Saved', 'تم الحفظ') : tr('Save failed', 'فشل الحفظ')), data.success ? 'success' : 'error');
    if (data.success) loadKnowledge();
  } catch (err) {
    showToast(tr('Save failed: ', 'فشل الحفظ: ') + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// 6. SETTINGS TAB
async function loadSettings() {
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    if (data.success) {
      const s = data.settings;
      // Meta
      document.getElementById('meta-access-token').value = s.meta?.page_access_token || '';
      document.getElementById('meta-page-id').value = s.meta?.page_id || '';
      document.getElementById('meta-ig-id').value = s.meta?.instagram_account_id || '';
      document.getElementById('meta-verify-token').value = s.meta?.verify_token || 'attlead_meta_verify_token_2026';
      document.getElementById('meta-auto-reply-comments').checked = s.meta?.auto_reply_comments !== false;
      document.getElementById('meta-auto-dm-on-interest').checked = s.meta?.auto_dm_on_interest !== false;
      document.getElementById('meta-app-secret').value = s.meta?.app_secret || '';
      document.getElementById('meta-app-id').value = s.meta?.app_id || '';
      document.getElementById('meta-login-config-id').value = s.meta?.login_config_id || '';
      loadMetaOauthInfo();
      document.getElementById('meta-comment-reply-template').value = s.meta?.comment_reply_template || '';
      document.getElementById('meta-auto-dm-template').value = s.meta?.auto_dm_template || '';

      // Bot behaviour
      document.getElementById('bot-reply-delay').value = s.bot?.reply_delay_seconds ?? 3;
      document.getElementById('bot-quote-replies').checked = s.bot?.quote_replies !== false;
      document.getElementById('bot-typing-indicator').checked = s.bot?.typing_indicator !== false;
      document.getElementById('bot-pause-on-human').checked = s.bot?.pause_on_human_reply !== false;
      document.getElementById('bot-human-pause-hours').value = String(s.bot?.human_pause_hours ?? 0);
      document.getElementById('wa-mode').value = s.whatsapp?.mode || 'qr';
      applyWaModeVisibility();

      // WhatsApp
      document.getElementById('wa-phone-id').value = s.whatsapp?.phone_number_id || '';
      document.getElementById('wa-token').value = s.whatsapp?.access_token || '';
      document.getElementById('wa-linked-phone').value = s.whatsapp?.linked_phone || '00962780908299';
      document.getElementById('wa-form-template-name').value = s.whatsapp?.form_followup_template_name || '';
      document.getElementById('wa-form-template-language').value = s.whatsapp?.form_followup_template_language || '';
      document.getElementById('wa-verify-token').value = s.whatsapp?.verify_token || 'attlead_whatsapp_verify_token_2026';

      // Supabase
      document.getElementById('supa-url').value = s.supabase?.url || '';
      document.getElementById('supa-key').value = s.supabase?.service_role_key || s.supabase?.anon_key || '';
      // Checked by default while Supabase isn't set up yet, so entering credentials just works.
      document.getElementById('supa-enabled').checked = s.supabase?.enabled !== false || !s.supabase?.url;

      // Google Sheets
      document.getElementById('sheet-webhook-url').value = s.google_sheets?.webhook_url || '';
      document.getElementById('sheet-name').value = s.google_sheets?.sheet_name || 'Leads';
      document.getElementById('sheet-id').value = s.google_sheets?.sheet_id || '';
      document.getElementById('sheet-sa-json').value = s.google_sheets?.service_account_json || '';
      document.getElementById('sheet-auto-sync').checked = s.google_sheets?.auto_sync !== false;
      document.getElementById('google-form-url').value = s.google_sheets?.form_url || '';
      document.getElementById('google-form-auto-sync').checked = s.google_sheets?.form_auto_sync !== false;
      showServiceAccountEmail(s.google_sheets?.service_account_email || '');

      // Notifications
      notifyRecipients = Array.isArray(s.notifications?.recipients) ? [...s.notifications.recipients] : [];
      renderNotifyRecipients();
      document.getElementById('gmail-user').value = s.notifications?.gmail_user || '';
      document.getElementById('gmail-app-password').value = s.notifications?.gmail_app_password || '';
      document.getElementById('dashboard-url').value = s.notifications?.dashboard_url || window.location.origin;
      document.getElementById('notify-enabled').checked = s.notifications?.enabled !== false;
      document.getElementById('notify-new-messages').checked = s.notifications?.notify_new_messages_after_handoff !== false;
      document.getElementById('customer-service-wa-number').value = s.notifications?.whatsapp_number || '';
      document.getElementById('handoff-threshold').value = s.handoff?.closing_deal_threshold_percent ?? 85;
      loadNotifyLog();

      // Sales team / hours / follow-ups / report / backup / images
      teamMembers = Array.isArray(s.sales_team?.members) ? s.sales_team.members.map(m => ({ ...m })) : [];
      renderTeam();
      const bh = s.business_hours || {};
      document.getElementById('bh-enabled').checked = bh.enabled !== false;
      const days = Array.isArray(bh.days) ? bh.days.map(Number) : [0, 1, 2, 3, 4];
      document.querySelectorAll('.bh-day').forEach(cb => { cb.checked = days.includes(Number(cb.value)); });
      document.getElementById('bh-start').value = bh.start || '09:00';
      document.getElementById('bh-end').value = bh.end || '17:00';
      document.getElementById('bh-after-msg').value = bh.after_hours_message || 'تمام 🙏 دوامنا خلص هلق، بس {rep} رح يتواصل معك {time} لمتابعة كل التفاصيل وترتيب كل شيء معك. شكراً لاهتمامك وثقتك.';
      document.getElementById('bh-hold-emails').checked = !!bh.hold_emails_until_open;
      const cal = s.calendar || {};
      document.getElementById('cal-enabled').checked = !!cal.enabled;
      document.getElementById('cal-id').value = cal.oauth_email || cal.calendar_id || '';
      document.getElementById('cal-client-id').value = cal.google_client_id || '';
      document.getElementById('cal-client-secret').value = cal.google_client_secret || '';
      document.getElementById('cal-redirect').textContent = `${location.origin}/oauth/google/callback`;
      renderCalendarConnect(cal);
      const calDays = Array.isArray(cal.days) ? cal.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
      document.querySelectorAll('.cal-day').forEach(cb => { cb.checked = calDays.includes(Number(cb.value)); });
      document.getElementById('cal-all-day').checked = !!cal.all_day;
      document.getElementById('cal-start').value = cal.start || '09:00';
      document.getElementById('cal-end').value = cal.end || '21:00';
      document.getElementById('cal-duration').value = String(cal.duration_minutes || 30);
      document.getElementById('cal-notice').value = String(cal.min_notice_hours ?? 2);
      document.getElementById('cal-ahead').value = String(cal.days_ahead || 7);
      document.getElementById('cal-engineer').value = cal.engineer_name || '';
      document.getElementById('cal-link').value = cal.meeting_link || '';
      document.getElementById('cal-hours').style.display = cal.all_day ? 'none' : '';
      const fu = s.follow_up || {};
      document.getElementById('fu-enabled').checked = fu.enabled !== false;
      document.getElementById('fu-after-hours').value = String(fu.after_hours ?? 20);
      document.getElementById('fu-min-prob').value = fu.min_probability ?? 50;
      document.getElementById('fu-max').value = String(fu.max_per_customer ?? 2);
      document.getElementById('fu-use-ai').checked = fu.use_ai !== false;
      document.getElementById('fu-template').value = fu.template || 'أهلين {name} 👋 حبيت أطمّن عليك، إذا عندك أي سؤال بخصوص {topic} أنا موجود وبساعدك بكل سرور. شو رأيك نكمل؟';
      document.getElementById('rep-enabled').checked = s.daily_report?.enabled !== false;
      document.getElementById('rep-time').value = s.daily_report?.time || '20:00';
      document.getElementById('bk-enabled').checked = s.backup?.enabled !== false;
      document.getElementById('bk-keep').value = String(s.backup?.keep_days ?? 14);
      document.getElementById('image-understanding-enabled').checked = s.ai?.image_understanding_enabled !== false;
      loadBackupInfo();
      loadSupabaseSyncStatus();

      // AI
      const orKey = s.ai?.openrouter_api_key || '';
      const oaKey = s.ai?.openai_api_key || '';
      document.getElementById('openrouter-api-key').value = orKey;
      document.getElementById('call-openai-key').value = oaKey || orKey || '';
      const ph = s.phone_ai || {};
      document.getElementById('phone-enabled').checked = !!ph.enabled;
      document.getElementById('phone-sid').value = ph.twilio_account_sid || '';
      document.getElementById('phone-token').value = ph.twilio_auth_token || '';
      document.getElementById('phone-number').value = ph.twilio_number || '';
      document.getElementById('phone-transfer').value = ph.transfer_number || '';
      const pt = Number(ph.transfer_timeout) || 15;
      document.getElementById('phone-timeout').value = String(pt >= 30 ? 30 : pt >= 18 ? 18 : 15);
      document.getElementById('phone-mode').value = ph.mode === 'all' ? 'all' : 'no_answer';
      document.getElementById('phone-voice').value = ph.voice || 'marin';
      document.getElementById('phone-announce').checked = ph.announce_transcript !== false;
      const ac = s.ai_call || {};
      document.getElementById('call-enabled').checked = !!ac.enabled;
      document.getElementById('call-voice').value = ac.voice || 'marin';
      document.getElementById('call-max').value = String(ac.max_minutes || 15);
      document.getElementById('call-days').value = String(ac.link_days || 7);
      document.getElementById('call-questions').value = ac.extra_questions || '';
      document.getElementById('call-model').value = ac.model || 'gpt-4o-mini-realtime-preview';
      document.getElementById('openrouter-model').value = (s.ai?.openrouter_model && s.ai.openrouter_model !== 'anthropic/claude-3.7-sonnet') ? s.ai.openrouter_model : 'anthropic/claude-sonnet-5.5';
      document.getElementById('voice-transcription-enabled').checked = s.ai?.voice_transcription_enabled !== false;

      // Handoff
      document.getElementById('handoff-rep-name').value = s.handoff?.representative_name || 'م. مهند من قسم المبيعات';
      document.getElementById('handoff-message-text').value = s.handoff?.handoff_message || '';

      // Dynamic host for callback URLs
      const origin = window.location.origin;
      document.getElementById('meta-webhook-url-display').value = `${origin}/webhook/meta`;
      document.getElementById('wa-webhook-url-display').value = `${origin}/webhook/whatsapp`;

      updateNavbarPills(s);
      lastSettings = s;
    }
  } catch (err) {
    console.error('Error settings:', err);
  }
}

document.getElementById('btn-save-all-settings')?.addEventListener('click', async () => {
  const payload = {
    meta: {
      page_access_token: document.getElementById('meta-access-token').value,
      page_id: document.getElementById('meta-page-id').value,
      instagram_account_id: document.getElementById('meta-ig-id').value,
      verify_token: document.getElementById('meta-verify-token').value,
      auto_reply_comments: document.getElementById('meta-auto-reply-comments').checked,
      auto_dm_on_interest: document.getElementById('meta-auto-dm-on-interest').checked,
      app_secret: document.getElementById('meta-app-secret').value,
      app_id: document.getElementById('meta-app-id').value.trim(),
      login_config_id: document.getElementById('meta-login-config-id').value.trim(),
      comment_reply_template: document.getElementById('meta-comment-reply-template').value,
      auto_dm_template: document.getElementById('meta-auto-dm-template').value
    },
    sales_team: { members: teamMembers },
    business_hours: {
      enabled: document.getElementById('bh-enabled').checked,
      days: [...document.querySelectorAll('.bh-day')].filter(cb => cb.checked).map(cb => Number(cb.value)),
      start: document.getElementById('bh-start').value || '09:00',
      end: document.getElementById('bh-end').value || '17:00',
      after_hours_message: document.getElementById('bh-after-msg').value.trim(),
      hold_emails_until_open: document.getElementById('bh-hold-emails').checked
    },
    phone_ai: {
      enabled: document.getElementById('phone-enabled').checked,
      twilio_account_sid: document.getElementById('phone-sid').value.trim(),
      twilio_auth_token: document.getElementById('phone-token').value,
      twilio_number: document.getElementById('phone-number').value.trim(),
      transfer_number: document.getElementById('phone-transfer').value.trim(),
      transfer_timeout: Number(document.getElementById('phone-timeout').value) || 15,
      mode: document.getElementById('phone-mode').value,
      voice: document.getElementById('phone-voice').value,
      announce_transcript: document.getElementById('phone-announce').checked
    },
    ai_call: {
      enabled: document.getElementById('call-enabled').checked,
      voice: document.getElementById('call-voice').value,
      max_minutes: Number(document.getElementById('call-max').value) || 15,
      link_days: Number(document.getElementById('call-days').value) || 7,
      extra_questions: document.getElementById('call-questions').value.trim(),
      model: document.getElementById('call-model').value.trim() || 'gpt-4o-mini-realtime-preview'
    },
    calendar: {
      enabled: document.getElementById('cal-enabled').checked,
      calendar_id: document.getElementById('cal-id').value.trim(),
      google_client_id: document.getElementById('cal-client-id').value.trim(),
      google_client_secret: document.getElementById('cal-client-secret').value,
      days: [...document.querySelectorAll('.cal-day')].filter(cb => cb.checked).map(cb => Number(cb.value)),
      all_day: document.getElementById('cal-all-day').checked,
      start: document.getElementById('cal-start').value || '09:00',
      end: document.getElementById('cal-end').value || '21:00',
      duration_minutes: Number(document.getElementById('cal-duration').value) || 30,
      min_notice_hours: Number(document.getElementById('cal-notice').value),
      days_ahead: Number(document.getElementById('cal-ahead').value) || 7,
      engineer_name: document.getElementById('cal-engineer').value.trim() || 'المهندس',
      meeting_link: document.getElementById('cal-link').value.trim()
    },
    follow_up: {
      enabled: document.getElementById('fu-enabled').checked,
      after_hours: Number(document.getElementById('fu-after-hours').value) || 20,
      min_probability: Number(document.getElementById('fu-min-prob').value) || 50,
      max_per_customer: Number(document.getElementById('fu-max').value) || 2,
      use_ai: document.getElementById('fu-use-ai').checked,
      template: document.getElementById('fu-template').value.trim()
    },
    daily_report: {
      enabled: document.getElementById('rep-enabled').checked,
      time: document.getElementById('rep-time').value || '20:00'
    },
    backup: {
      enabled: document.getElementById('bk-enabled').checked,
      keep_days: Number(document.getElementById('bk-keep').value) || 14
    },
    bot: {
      reply_delay_seconds: Math.max(0, Number(document.getElementById('bot-reply-delay').value) || 0),
      quote_replies: document.getElementById('bot-quote-replies').checked,
      typing_indicator: document.getElementById('bot-typing-indicator').checked,
      pause_on_human_reply: document.getElementById('bot-pause-on-human').checked,
      human_pause_hours: Number(document.getElementById('bot-human-pause-hours').value) || 0
    },
    whatsapp: {
      phone_number_id: document.getElementById('wa-phone-id').value,
      access_token: document.getElementById('wa-token').value,
      linked_phone: document.getElementById('wa-linked-phone').value,
      form_followup_template_name: document.getElementById('wa-form-template-name').value,
      form_followup_template_language: document.getElementById('wa-form-template-language').value,
      verify_token: document.getElementById('wa-verify-token').value,
      mode: document.getElementById('wa-mode').value
    },
    supabase: {
      url: document.getElementById('supa-url').value,
      service_role_key: document.getElementById('supa-key').value,
      enabled: document.getElementById('supa-enabled').checked
    },
    google_sheets: {
      webhook_url: document.getElementById('sheet-webhook-url').value,
      sheet_name: document.getElementById('sheet-name').value,
      sheet_id: document.getElementById('sheet-id').value,
      service_account_json: document.getElementById('sheet-sa-json').value.trim(),
      auto_sync: document.getElementById('sheet-auto-sync').checked,
      form_url: document.getElementById('google-form-url').value.trim(),
      form_auto_sync: document.getElementById('google-form-auto-sync').checked
    },
    notifications: {
      recipients: notifyRecipients,
      gmail_user: document.getElementById('gmail-user').value.trim(),
      gmail_app_password: document.getElementById('gmail-app-password').value,
      dashboard_url: document.getElementById('dashboard-url').value.trim(),
      enabled: document.getElementById('notify-enabled').checked,
      notify_new_messages_after_handoff: document.getElementById('notify-new-messages').checked,
      whatsapp_number: document.getElementById('customer-service-wa-number').value.trim()
    },
    ai: {
      provider: 'openrouter',
      openrouter_api_key: document.getElementById('openrouter-api-key').value.trim() ||
        (document.getElementById('call-openai-key').value.trim().startsWith('sk-or-') ? document.getElementById('call-openai-key').value.trim() : ''),
      openai_api_key: document.getElementById('call-openai-key').value.trim().startsWith('sk-or-') ? '' : document.getElementById('call-openai-key').value.trim(),
      openrouter_model: document.getElementById('openrouter-model').value.trim() || 'openai/gpt-4o-mini',
      voice_transcription_enabled: document.getElementById('voice-transcription-enabled').checked,
      image_understanding_enabled: document.getElementById('image-understanding-enabled').checked
    },
    handoff: {
      representative_name: document.getElementById('handoff-rep-name').value,
      handoff_message: document.getElementById('handoff-message-text').value,
      auto_stop_bot_after_handoff: true,
      closing_deal_threshold_percent: Number(document.getElementById('handoff-threshold').value) || 85
    }
  };

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.success) {
      showToast(tr('Settings saved!', 'تم حفظ وتحديث الإعدادات بنجاح!'), 'success');
      loadSettings();
    } else {
      showToast(data.message || tr('Failed to save settings', 'فشل حفظ الإعدادات'), 'error');
    }
  } catch (err) {
    showToast(tr('Failed to save settings', 'فشل حفظ الإعدادات'), 'error');
  }
});

// One-click Meta connect: return link + which permissions are granted.
async function loadMetaOauthInfo() {
  try {
    const d = await (await fetch('/api/meta/oauth/info')).json();
    if (!d.success) return;
    document.getElementById('meta-oauth-redirect').value = d.redirect_uri;
    // Meta app set once on the server → users only see the login button.
    metaAppManaged = !!d.managed;
    document.querySelectorAll('.meta-dev-only').forEach(el => { el.style.display = d.managed ? 'none' : ''; });
    const btn = document.getElementById('btn-meta-oauth');
    btn.innerHTML = `<i class="fa-brands fa-facebook"></i> ${escapeHtml(d.connected ? tr('Re-sign in with Facebook', 'إعادة تسجيل الدخول بفيسبوك') : tr('Sign in with Facebook and Instagram', 'سجّل دخول بفيسبوك وإنستغرام'))}`;
    const who = document.getElementById('meta-connected-as');
    who.style.display = d.connected ? 'block' : 'none';
    who.classList.add('no-i18n');
    who.innerHTML = d.connected
      ? `${escapeHtml(tr('Connected:', 'مربوط:'))} ${escapeHtml(d.page_name || tr('Facebook Page', 'صفحة فيسبوك'))}${d.instagram_username ? ` + Instagram @${escapeHtml(d.instagram_username)}` : ''}${d.granted?.length ? ` — ${d.granted.length} ${escapeHtml(tr('permissions', 'صلاحية'))}` : ''}`
      : '';
    if (!document.getElementById('meta-app-id').value && d.app_id) document.getElementById('meta-app-id').value = d.app_id;
    const granted = new Set(d.granted || []);
    document.getElementById('meta-scopes-list').innerHTML = Object.entries(d.scopes).map(([k, label]) =>
      `<div>${granted.size ? (granted.has(k) ? '<i class="fa-solid fa-circle-check st-ok"></i>' : '<i class="fa-solid fa-circle-xmark st-bad"></i>') : '•'} <code>${escapeHtml(k)}</code> — <span class="no-i18n">${escapeHtml(label)}</span></div>`).join('') +
      (d.connected_at ? `<div style="margin-top:4px;">${escapeHtml(tr('Last connected:', 'آخر ربط:'))} ${escapeHtml(new Date(d.connected_at).toLocaleString('en-GB'))}</div>` : '');
  } catch { /* optional */ }
}

// The connect button needs App ID + Secret saved first.
let metaAppManaged = false;
document.getElementById('btn-meta-oauth')?.addEventListener('click', async (e) => {
  if (metaAppManaged) return; // plain link: straight to Facebook
  const appId = document.getElementById('meta-app-id').value.trim();
  const secret = document.getElementById('meta-app-secret').value.trim();
  if (!appId || !secret) {
    e.preventDefault();
    showToast(tr('Enter App ID and App Secret first', 'اكتب App ID و App Secret أولاً'), 'error');
    return;
  }
  e.preventDefault();
  // Save them (and anything else typed) before leaving for Facebook.
  await fetch('/api/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ meta: { app_id: appId, app_secret: secret, login_config_id: document.getElementById('meta-login-config-id').value.trim(), page_id: document.getElementById('meta-page-id').value.trim() } })
  });
  location.href = '/api/meta/oauth/start';
});

// Back from Facebook: show the result.
window.addEventListener('DOMContentLoaded', () => {
  const q = new URLSearchParams(location.search);
  const r = q.get('meta_oauth');
  if (!r) return;
  switchTab('settings');
  window.showSettingsSection?.('connect', 'meta');
  showToast(q.get('msg') || (r === 'ok' ? tr('Connected', 'تم الربط') : tr('Connection failed', 'فشل الربط')), r === 'ok' ? 'success' : 'error');
  const box = document.getElementById('meta-diagnose-result');
  box.style.display = 'block';
  box.innerHTML = `${r === 'ok' ? '<i class="fa-solid fa-circle-check st-ok"></i>' : r === 'partial' ? '<i class="fa-solid fa-triangle-exclamation st-warn"></i>' : '<i class="fa-solid fa-circle-xmark st-bad"></i>'} <span class="no-i18n">${escapeHtml(q.get('msg') || '')}</span>`;
  history.replaceState(null, '', '/?tab=settings');
});

// Test Connection Buttons
document.getElementById('btn-meta-diagnose')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-meta-diagnose');
  const box = document.getElementById('meta-diagnose-result');
  btn.disabled = true;
  box.style.display = 'block';
  box.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(tr('Asking Meta directly...', 'جاري الاستعلام من Meta مباشرة...'))}`;
  try {
    const data = await (await fetch('/api/meta/diagnose')).json();
    if (!data.success) throw new Error(data.message);
    const rows = data.checks.map(c => `
      <div style="padding: 6px 0; border-bottom: 1px solid var(--border-color);">
        ${c.ok ? '<i class="fa-solid fa-circle-check st-ok"></i>' : '<i class="fa-solid fa-circle-xmark st-bad"></i>'} <strong class="no-i18n">${escapeHtml(c.label)}:</strong> <span class="no-i18n">${escapeHtml(c.detail || '')}</span>
        ${!c.ok && c.fix ? `<div class="no-i18n" style="color: var(--status-warning-ink); font-size: 13px;">${escapeHtml(c.fix)}</div>` : ''}
      </div>`).join('');
    const log = (data.webhook_log || []).slice(0, 15).map(e =>
      `<div class="no-i18n">${escapeHtml(new Date(e.at).toLocaleTimeString(uiLocale()))} — <strong>${escapeHtml(e.object)}</strong> ${escapeHtml(e.kind)} ${escapeHtml(e.detail || '')}</div>`).join('');
    box.innerHTML = rows + `
      <div style="margin-top: 10px;"><strong>${escapeHtml(tr('Recent events from Meta (since last server start):', 'آخر أحداث وصلت من Meta (منذ آخر تشغيل للسيرفر):'))}</strong></div>
      ${log || `<div style="color: var(--text-muted);">${escapeHtml(tr('No events yet — send a test message or comment and click the button again.', 'لا توجد أحداث حتى الآن — أرسل رسالة أو تعليقاً تجريبياً ثم اضغط الزر مرة أخرى.'))}</div>`}`;
  } catch (err) {
    box.innerHTML = `<span class="no-i18n">${escapeHtml(err.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('btn-test-meta-conn')?.addEventListener('click', async () => {
  const token = document.getElementById('meta-access-token').value;
  showToast(tr('Testing the Meta API connection...', 'جاري فحص اتصال Meta API...'), 'info');
  const res = await fetch('/api/settings/test-meta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ page_access_token: token, page_id: document.getElementById('meta-page-id').value, app_secret: document.getElementById('meta-app-secret').value })
  });
  const data = await res.json();
  showToast(data.message, data.success ? 'success' : 'error');
});

document.getElementById('btn-test-whatsapp-conn')?.addEventListener('click', async () => {
  const phoneId = document.getElementById('wa-phone-id').value;
  const token = document.getElementById('wa-token').value;
  showToast(tr('Testing the WhatsApp API connection...', 'جاري فحص اتصال WhatsApp API...'), 'info');
  const res = await fetch('/api/settings/test-whatsapp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone_number_id: phoneId, access_token: token })
  });
  const data = await res.json();
  showToast(data.message, data.success ? 'success' : 'error');
});

document.getElementById('btn-test-supabase-conn')?.addEventListener('click', async () => {
  const url = document.getElementById('supa-url').value;
  const key = document.getElementById('supa-key').value;
  showToast(tr('Testing Supabase...', 'جاري فحص اتصال Supabase...'), 'info');
  const res = await fetch('/api/settings/test-supabase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, key })
  });
  const data = await res.json();
  showToast(data.message, data.success ? 'success' : 'error');
});

document.getElementById('btn-test-sheet-conn')?.addEventListener('click', async () => {
  showToast(tr('Testing Google Sheets...', 'جاري فحص الربط مع Google Sheets...'), 'info');
  const res = await fetch('/api/settings/test-google-sheets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      webhook_url: document.getElementById('sheet-webhook-url').value,
      sheet_id: document.getElementById('sheet-id').value,
      sheet_name: document.getElementById('sheet-name').value,
      service_account_json: document.getElementById('sheet-sa-json').value.trim()
    })
  });
  const data = await res.json();
  if (data.service_account_email) showServiceAccountEmail(data.service_account_email);
  showToast(data.message, data.success ? 'success' : 'error');
});

// Modals
document.getElementById('btn-open-sheet-script-modal')?.addEventListener('click', async () => {
  const modal = document.getElementById('modal-script');
  modal.style.display = 'flex';
  const res = await fetch('/google_apps_script.js');
  const text = await res.text();
  document.getElementById('apps-script-code-box').value = text;
});

document.getElementById('btn-show-sql-schema')?.addEventListener('click', async () => {
  const modal = document.getElementById('modal-sql');
  modal.style.display = 'flex';
  const res = await fetch('/supabase_schema.sql');
  const text = await res.text();
  document.getElementById('sql-schema-code-box').value = text;
});

// Sync current lead from side panel
document.getElementById('btn-sync-current-lead')?.addEventListener('click', async () => {
  if (!activeConvId) return;
  const res = await fetch('/api/leads');
  const data = await res.json();
  const lead = (data.leads || []).find(l => l.conversation_id === activeConvId);
  if (lead) {
    await syncLeadToSheet(lead.id);
  } else {
    showToast(tr('This conversation has not been qualified as a lead yet', 'هذه المحادثة لم تصل بعد لمرحلة تأهيل العميل كـ Lead مسجل'), 'info');
  }
});

// Helper functions
function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit' });
}

function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function updateNavbarPills(s) {
  if (!s) return;
  window.renderConnections?.(s);
  const metaPill = document.getElementById('pill-meta');
  const waPill = document.getElementById('pill-whatsapp');
  const supaPill = document.getElementById('pill-supabase');
  const sheetsPill = document.getElementById('pill-sheets');

  if (s.meta?.page_access_token) {
    metaPill.className = 'status-chip success';
    metaPill.innerHTML = `<span class="status-indicator"></span><i class="fa-brands fa-meta"></i> <span>${escapeHtml(tr('Meta connected', 'Meta متصل'))}</span>`;
  } else {
    metaPill.className = 'status-chip warning';
    metaPill.innerHTML = `<span class="status-indicator"></span><i class="fa-brands fa-meta"></i> <span>${escapeHtml(tr('Meta ready to connect', 'Meta جاهز للربط'))}</span>`;
  }

  if ((s.whatsapp?.mode || 'qr') === 'qr') {
    waPill.className = s.whatsapp?.qr_connected_number ? 'status-chip success' : 'status-chip warning';
    waPill.innerHTML = s.whatsapp?.qr_connected_number
      ? `<span class="status-indicator"></span><i class="fa-brands fa-whatsapp"></i> <span class="no-i18n">WhatsApp +${escapeHtml(s.whatsapp.qr_connected_number)}</span>`
      : `<span class="status-indicator"></span><i class="fa-brands fa-whatsapp"></i> <span>${escapeHtml(tr('WhatsApp not connected', 'WhatsApp غير مربوط'))}</span>`;
  } else if (s.whatsapp?.phone_number_id && s.whatsapp?.access_token) {
    waPill.className = 'status-chip success';
    waPill.innerHTML = `<span class="status-indicator"></span><i class="fa-brands fa-whatsapp"></i> <span>${escapeHtml(tr('WhatsApp connected', 'WhatsApp متصل'))}</span>`;
  } else {
    waPill.className = 'status-chip info';
    waPill.innerHTML = `<span class="status-indicator"></span><i class="fa-brands fa-whatsapp"></i> <span>${escapeHtml(tr('WhatsApp ready', 'WhatsApp جاهز'))}</span>`;
  }

  if (s.supabase?.url && (s.supabase?.service_role_key || s.supabase?.anon_key)) {
    supaPill.className = 'status-chip success';
    supaPill.innerHTML = `<span class="status-indicator"></span><i class="fa-solid fa-database"></i> <span>${escapeHtml(tr('Supabase connected', 'Supabase متصل'))}</span>`;
  } else {
    supaPill.className = 'status-chip info';
    supaPill.innerHTML = `<span class="status-indicator"></span><i class="fa-solid fa-database"></i> <span>${escapeHtml(tr('Supabase local/active', 'Supabase محلي/نشط'))}</span>`;
  }

  if (s.google_sheets?.webhook_url || s.google_sheets?.sheet_id) {
    sheetsPill.className = 'status-chip success';
    sheetsPill.innerHTML = `<span class="status-indicator"></span><i class="fa-solid fa-table"></i> <span>${escapeHtml(tr('Sheets synced', 'Sheets متزامن'))}</span>`;
  } else {
    sheetsPill.className = 'status-chip warning';
    sheetsPill.innerHTML = `<span class="status-indicator"></span><i class="fa-solid fa-table"></i> <span>${escapeHtml(tr('Sheets not linked', 'Sheets بانتظار الرابط'))}</span>`;
  }
}

// Initial Run
window.addEventListener('DOMContentLoaded', () => {
  loadConversations().then(() => {
    const target = new URLSearchParams(window.location.search).get('conversation');
    if (target && conversations.some(c => c.id === target)) openConversation(target);
    window.renderHome?.();
  });
  loadSettings();
});


// 7. WHATSAPP QR LINKING
let waPollTimer = null;

function applyWaModeVisibility() {
  const mode = document.getElementById('wa-mode')?.value || 'qr';
  document.getElementById('wa-qr-section').style.display = mode === 'qr' ? '' : 'none';
  document.getElementById('wa-cloud-section').style.display = mode === 'cloud_api' ? '' : 'none';
  if (mode === 'qr') startWaPolling(); else stopWaPolling();
}

function startWaPolling() {
  if (waPollTimer) return;
  refreshWaStatus();
  waPollTimer = setInterval(() => {
    if (!document.getElementById('view-settings').classList.contains('active')) return;
    refreshWaStatus();
  }, 2500);
}
function stopWaPolling() { clearInterval(waPollTimer); waPollTimer = null; }

async function refreshWaStatus() {
  try {
    const res = await fetch('/api/whatsapp/status');
    const st = await res.json();
    renderWaStatus(st);
  } catch (e) { /* ignore */ }
}

function renderWaStatus(st) {
  const statusEl = document.getElementById('wa-qr-status');
  const img = document.getElementById('wa-qr-img');
  const help = document.getElementById('wa-qr-help');
  const code = document.getElementById('wa-pairing-code');
  const btnConnect = document.getElementById('btn-wa-connect');
  const btnPair = document.getElementById('btn-wa-pair');
  const btnLogout = document.getElementById('btn-wa-logout');

  img.style.display = 'none'; help.style.display = 'none'; code.style.display = 'none';
  btnConnect.style.display = ''; btnPair.style.display = ''; btnLogout.style.display = 'none';
  statusEl.className = 'wa-qr-status';

  if (st.status === 'connected') {
    statusEl.classList.add('ok');
    statusEl.innerHTML = `<i class="fa-solid fa-circle-check"></i> <span class="no-i18n">${escapeHtml(tr('Connected to', 'مربوط بالرقم'))} +${escapeHtml(st.connected_number || '')}${st.connected_name ? ' — ' + escapeHtml(st.connected_name) : ''}</span>`;
    if (st.number_mismatch) {
      statusEl.innerHTML += `<div style="color:var(--status-warning-ink); font-size:13px; margin-top:6px;">${escapeHtml(tr(`Connected number differs from entered number (${st.expected_number})`, `الرقم المربوط مختلف عن الرقم المدخل (${st.expected_number})`))}</div>`;
    }
    btnConnect.style.display = 'none'; btnPair.style.display = 'none'; btnLogout.style.display = '';
  } else if (st.status === 'qr') {
    statusEl.innerHTML = escapeHtml(tr('Scan the code with your phone', 'امسح الكود من هاتفك'));
    if (st.qr) { img.src = st.qr; img.style.display = ''; }
    if (st.pairing_code) { code.textContent = st.pairing_code; code.style.display = ''; }
    help.style.display = '';
    btnConnect.style.display = 'none';
  } else if (st.status === 'connecting') {
    statusEl.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(tr('Connecting...', 'جاري الاتصال...'))}`;
    btnConnect.style.display = 'none';
  } else {
    statusEl.innerHTML = escapeHtml(tr('Not connected — click "Generate QR"', 'غير مربوط — اضغط "توليد QR"'));
  }
}

document.getElementById('wa-mode')?.addEventListener('change', applyWaModeVisibility);

document.getElementById('btn-wa-connect')?.addEventListener('click', async () => {
  const res = await fetch('/api/whatsapp/connect', { method: 'POST' });
  const data = await res.json();
  if (!data.success) showToast(data.message, 'error');
  renderWaStatus(data);
  startWaPolling();
});

document.getElementById('btn-wa-pair')?.addEventListener('click', async () => {
  const phone = document.getElementById('wa-linked-phone').value;
  showToast(tr('Generating the link code...', 'جاري توليد كود الربط...'), 'info');
  const res = await fetch('/api/whatsapp/pairing-code', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone })
  });
  const data = await res.json();
  if (data.success) {
    showToast(tr('WhatsApp → Linked devices → Link a device → Link with phone number, then enter the code', 'واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف، وأدخل الكود'), 'success');
    refreshWaStatus();
  } else showToast(data.message, 'error');
});

document.getElementById('btn-wa-logout')?.addEventListener('click', async () => {
  if (!confirm(tr('Disconnect this WhatsApp number from the bot?', 'هل تريد فصل رقم واتساب عن البوت؟'))) return;
  const res = await fetch('/api/whatsapp/logout', { method: 'POST' });
  const data = await res.json();
  showToast(data.message || tr('Disconnected', 'تم الفصل'), 'info');
  renderWaStatus(data);
});


// 8. EMAIL NOTIFICATIONS + SHEETS HELPERS
let notifyRecipients = [];

function renderNotifyRecipients() {
  const box = document.getElementById('notify-email-list');
  if (!box) return;
  box.innerHTML = notifyRecipients.length
    ? notifyRecipients.map((e, i) => `<span class="email-chip no-i18n">${escapeHtml(e)} <button type="button" data-i="${i}" title="${escapeHtml(tr('Delete', 'حذف'))}">×</button></span>`).join('')
    : `<span style="font-size: 13px; color: var(--text-muted);">${escapeHtml(tr('No emails yet', 'لا يوجد إيميلات بعد'))}</span>`;
  box.querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', () => {
    notifyRecipients.splice(Number(b.dataset.i), 1);
    renderNotifyRecipients();
    showToast(tr('Click "Save settings" to apply', 'اضغط "حفظ وتحديث الإعدادات" لتثبيت التغيير'), 'info');
  }));
}

document.getElementById('btn-add-notify-email')?.addEventListener('click', () => {
  const input = document.getElementById('notify-email-input');
  const email = input.value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showToast(tr('Enter a valid email', 'اكتب إيميل صحيح'), 'error');
  if (!notifyRecipients.includes(email)) notifyRecipients.push(email);
  input.value = '';
  renderNotifyRecipients();
  showToast(tr('Added — click "Save settings" to apply', 'تمت الإضافة — اضغط "حفظ وتحديث الإعدادات" لتثبيتها'), 'info');
});

document.getElementById('btn-test-email')?.addEventListener('click', async () => {
  showToast(tr('Sending a test email... (save settings first if you changed something)', 'جاري إرسال بريد تجريبي... (احفظ الإعدادات أولاً إذا عدّلت شيئاً)'), 'info');
  const res = await fetch('/api/notifications/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipients: notifyRecipients })
  });
  const data = await res.json();
  showToast(data.message, data.success ? 'success' : 'error');
  loadNotifyLog();
});

async function loadNotifyLog() {
  const box = document.getElementById('notify-log');
  if (!box) return;
  try {
    const res = await fetch('/api/notifications/log');
    const data = await res.json();
    const items = (data.log || []).slice(0, 6);
    box.innerHTML = items.length ? items.map(n => `
      <div class="notify-log-item">
        <span>${n.status === 'sent' ? '<i class="fa-solid fa-circle-check st-ok"></i>' : '<i class="fa-solid fa-circle-xmark st-bad"></i>'}</span>
        <span class="no-i18n">${escapeHtml(n.subject || n.type)}</span>
        <span style="color: var(--text-muted);">${formatTime(n.created_at)}</span>
        ${n.error ? `<div class="no-i18n" style="color:var(--status-danger-ink); font-size: 13px; width: 100%;">${escapeHtml(n.error)}</div>` : ''}
      </div>`).join('') : `<span style="color: var(--text-muted);">${escapeHtml(tr('No notifications yet', 'لا يوجد إشعارات بعد'))}</span>`;
  } catch (e) { /* ignore */ }
}

function showServiceAccountEmail(email) {
  const box = document.getElementById('sheet-sa-email-box');
  if (!box) return;
  box.style.display = email ? '' : 'none';
  document.getElementById('sheet-sa-email').value = email || '';
}

document.getElementById('sheet-sa-json')?.addEventListener('input', (e) => {
  try {
    const j = JSON.parse(e.target.value);
    if (j.client_email) showServiceAccountEmail(j.client_email);
  } catch (err) { /* still typing */ }
});

async function notifyLead(leadId) {
  showToast(tr('Emailing customer details...', 'جاري إرسال تفاصيل العميل بالإيميل...'), 'info');
  const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/notify`, { method: 'POST' });
  const data = await res.json();
  showToast(data.message, data.success ? 'success' : 'error');
  loadLeads();
}

// 9. SYSTEM HEALTH CHECK
document.getElementById('btn-run-health')?.addEventListener('click', async () => {
  const box = document.getElementById('health-results');
  const btn = document.getElementById('btn-run-health');
  btn.disabled = true;
  box.innerHTML = `<div style="color: var(--text-muted); font-size: 14px;"><i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(tr('Checking... (up to 25 seconds)', 'جاري الفحص... (حتى 25 ثانية)'))}</div>`;
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    const icon = { ok: '<i class="fa-solid fa-circle-check st-ok"></i>', warn: '<i class="fa-solid fa-triangle-exclamation st-warn"></i>', error: '<i class="fa-solid fa-circle-xmark st-bad"></i>' };
    box.innerHTML = `
      <div class="health-summary">
        <span class="badge-pill success">${data.summary.ok} ${escapeHtml(tr('healthy', 'يعمل'))}</span>
        <span class="badge-pill warning">${data.summary.warn} ${escapeHtml(tr('warnings', 'تنبيه'))}</span>
        <span class="badge-pill danger">${data.summary.error} ${escapeHtml(tr('issues', 'مشكلة'))}</span>
      </div>
      ${data.results.map(r => `
        <div class="health-row ${r.status}">
          <span class="health-icon">${icon[r.status]}</span>
          <div><strong class="no-i18n">${escapeHtml(r.label)}</strong><div class="health-msg no-i18n">${escapeHtml(r.message)}</div></div>
        </div>`).join('')}`;
  } catch (e) {
    box.innerHTML = `<div style="color:var(--status-danger-ink)">${escapeHtml(tr('Could not run the check', 'تعذر تشغيل الفحص'))}</div>`;
  } finally {
    btn.disabled = false;
  }
});

// Why is the bot off for this customer?
function botOffLabel(conv) {
  if (conv.pause_reason === 'human_reply') {
    const until = conv.bot_paused_until
      ? tr(
          ` until ${new Date(conv.bot_paused_until).toLocaleString(uiLocale(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'numeric' })}`,
          ` لغاية ${new Date(conv.bot_paused_until).toLocaleString(uiLocale(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'numeric' })}`
        )
      : tr(' until you resume it', ' حتى إعادة تشغيله');
    return tr(
      `Paused — agent replied${conv.pause_source ? ' from ' + conv.pause_source : ''}${until}`,
      `موقوف — موظف رد${conv.pause_source ? ' من ' + conv.pause_source : ''}${until}`
    );
  }
  if (conv.pause_reason === 'manual') return tr('Paused manually', 'موقوف يدوياً');
  return tr('Handed to an agent — bot is off', 'محوّل إلى الموظف — البوت لا يرد');
}

// 10. SALES TEAM / FOLLOW-UPS / REPORT / BACKUP
let teamMembers = [];

function renderTeam() {
  const box = document.getElementById('team-list');
  if (!box) return;
  box.innerHTML = teamMembers.length ? teamMembers.map((m, i) => `
    <div class="team-row">
      <label title="${escapeHtml(tr('Active', 'مفعّل'))}"><input type="checkbox" data-active="${i}" ${m.active !== false ? 'checked' : ''}></label>
      <strong class="no-i18n">${escapeHtml(m.name)}</strong>
      <span class="no-i18n" style="direction: ltr; color: var(--text-muted);">${escapeHtml(m.email)}</span>
      <button type="button" class="btn btn-secondary btn-sm btn-danger-ghost" data-remove="${i}" title="${escapeHtml(tr('Delete', 'حذف'))}"><i class="fa-solid fa-trash"></i></button>
    </div>`).join('') : `<span style="font-size: 13px; color: var(--text-muted);">${escapeHtml(tr('No agents — emails go to the admins.', 'لا يوجد موظفون — تُرسل الرسائل إلى بريد الإدارة.'))}</span>`;
  box.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', () => { teamMembers.splice(Number(b.dataset.remove), 1); renderTeam(); showToast(tr('Click "Save settings" to apply', 'اضغط "حفظ وتحديث الإعدادات" للتثبيت'), 'info'); }));
  box.querySelectorAll('[data-active]').forEach(cb => cb.addEventListener('change', () => { teamMembers[Number(cb.dataset.active)].active = cb.checked; }));
}

document.getElementById('btn-add-team')?.addEventListener('click', () => {
  const name = document.getElementById('team-new-name').value.trim();
  const email = document.getElementById('team-new-email').value.trim().toLowerCase();
  if (!name) return showToast(tr("Enter the agent's name", 'اكتب اسم الموظف'), 'error');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showToast(tr('Enter a valid email', 'اكتب إيميل صحيح'), 'error');
  if (teamMembers.some(m => m.email === email)) return showToast(tr('Email already added', 'البريد مضاف مسبقاً'), 'error');
  teamMembers.push({ id: email, name, email, active: true });
  document.getElementById('team-new-name').value = '';
  document.getElementById('team-new-email').value = '';
  renderTeam();
  showToast(tr('Added — click "Save settings"', 'تمت الإضافة — اضغط "حفظ وتحديث الإعدادات"'), 'info');
});

document.getElementById('btn-followup-preview')?.addEventListener('click', async () => {
  const data = await (await fetch('/api/follow-ups/preview')).json();
  const box = document.getElementById('fu-preview');
  const labels = {
    whatsapp: tr('WhatsApp', 'واتساب'),
    instagram_dm: tr('Instagram', 'إنستغرام'),
    facebook_messenger: tr('Messenger', 'ماسنجر')
  };
  box.innerHTML = data.candidates.length
    ? `<div style="margin-top:8px;">${escapeHtml(tr('Follow-ups will go to:', 'ستُرسل متابعة إلى:'))}</div>` + data.candidates.map(c => `<div class="no-i18n">• ${escapeHtml(c.name)} (${escapeHtml(labels[c.channel] || c.channel)}, ${c.score}%, ${escapeHtml(tr(`silent for ${c.silent_hours}h`, `منقطع منذ ${c.silent_hours} ساعة`))})</div>`).join('')
    : `<div style="margin-top:8px; color: var(--text-muted);">${escapeHtml(tr('No customers need a follow-up right now.', 'لا يوجد عملاء بحاجة إلى متابعة حالياً.'))}</div>`;
});

document.getElementById('btn-report-now')?.addEventListener('click', async () => {
  showToast(tr('Sending the report...', 'جاري إرسال التقرير...'), 'info');
  const data = await (await fetch('/api/reports/daily/send', { method: 'POST' })).json();
  showToast(data.message, data.success ? 'success' : 'error');
  loadNotifyLog();
});

async function loadBackupInfo() {
  try {
    const data = await (await fetch('/api/backup/list')).json();
    const el = document.getElementById('bk-last');
    if (el) {
      el.classList.toggle('no-i18n', Boolean(data.last));
      el.textContent = data.last
        ? tr(`Last backup: ${formatTime(data.last.at)} — backups/${data.last.folder} (${data.backups.length} backups)`, `آخر نسخة: ${formatTime(data.last.at)} — backups/${data.last.folder} (عدد النسخ: ${data.backups.length})`)
        : tr('No backups yet.', 'لا توجد نسخ احتياطية بعد.');
    }
  } catch (e) { /* ignore */ }
}

document.getElementById('btn-backup-now')?.addEventListener('click', async () => {
  const data = await (await fetch('/api/backup/now', { method: 'POST' })).json();
  showToast(data.message, data.success ? 'success' : 'error');
  loadBackupInfo();
});

// 11. SUPABASE SYNC STATUS
async function loadSupabaseSyncStatus() {
  const box = document.getElementById('supabase-sync-status');
  if (!box) return;
  try {
    const s = await (await fetch('/api/supabase/status')).json();
    if (!s.enabled) {
      box.innerHTML = escapeHtml(tr(
        'Supabase is not connected — conversations are only on the server. Once connected, all old data is uploaded automatically.',
        'Supabase غير مربوط — المحادثات محفوظة على الخادم فقط. عند الربط تُرفع جميع البيانات السابقة تلقائياً.'
      ));
      return;
    }
    const r = s.remote || {};
    const row = (label, local, remote) => `<div>${escapeHtml(label)}: <b>${remote ?? '?'}</b> ${escapeHtml(tr(`saved in Supabase of ${local}`, `محفوظ بـ Supabase من أصل ${local}`))}</div>`;
    box.innerHTML =
      row(tr('Conversations', 'المحادثات'), s.local.conversations, r.conversations) +
      row(tr('Messages', 'الرسائل'), s.local.messages, r.messages) +
      row(tr('Customers', 'العملاء'), s.local.leads, r.leads) +
      row(tr('Comments', 'التعليقات'), s.local.comments, r.comments) +
      (s.pending
        ? `<div style="color:var(--status-warning-ink);">${s.pending} ${escapeHtml(tr('changes waiting to sync (auto-retrying)', 'تغيير بانتظار الحفظ (تُعاد المحاولة تلقائياً)'))}</div>`
        : `<div style="color:var(--status-success-ink);">${escapeHtml(tr('Every change is saved automatically within 2 seconds', 'يُحفظ كل تغيير تلقائياً خلال ثانيتين'))}</div>`) +
      (s.last_full_sync ? `<div>${escapeHtml(tr('Last full check:', 'آخر فحص كامل:'))} ${formatTime(s.last_full_sync)}</div>` : '') +
      (s.last_error ? `<div class="no-i18n" style="color:var(--status-danger-ink);">${escapeHtml(s.last_error.message)}</div>` : '');
  } catch (e) {
    box.textContent = tr('Could not read the sync status', 'تعذر قراءة حالة المزامنة');
  }
}

document.getElementById('btn-supabase-sync')?.addEventListener('click', async () => {
  showToast(tr('Saving all data to Supabase...', 'جاري حفظ كل البيانات بـ Supabase...'), 'info');
  const data = await (await fetch('/api/supabase/sync', { method: 'POST' })).json();
  showToast(data.message, data.success ? 'success' : 'error');
  loadSupabaseSyncStatus();
});

// Small screens: the menu is a drawer, and a conversation opens full screen.
document.getElementById('nav-toggle')?.addEventListener('click', () => document.body.classList.toggle('nav-open'));
document.getElementById('nav-backdrop')?.addEventListener('click', () => document.body.classList.remove('nav-open'));
document.getElementById('chat-back')?.addEventListener('click', () => document.querySelector('.inbox-layout')?.classList.remove('chat-open'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.body.classList.remove('nav-open'); });

// Appointments: 24-hour toggle and calendar check (uses the saved settings).
document.getElementById('cal-all-day')?.addEventListener('change', (e) => {
  document.getElementById('cal-hours').style.display = e.target.checked ? 'none' : '';
});
document.getElementById('btn-calendar-test')?.addEventListener('click', async () => {
  const box = document.getElementById('calendar-test-result');
  box.innerHTML = `<span style="color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(tr('Checking the calendar... (save the settings first if you changed them)', 'جاري فحص التقويم... (احفظ الإعدادات أولاً إذا عدّلتها)'))}</span>`;
  try {
    const r = await (await fetch('/api/calendar/test', { method: 'POST' })).json();
    box.innerHTML = `${r.success ? '<i class="fa-solid fa-circle-check st-ok"></i>' : '<i class="fa-solid fa-circle-xmark st-bad"></i>'} <span class="no-i18n">${escapeHtml(r.message || '')}</span>`
      + (r.service_account_email ? `<div class="form-hint" style="margin-top: 6px;">${escapeHtml(tr('Service account:', 'حساب الخدمة:'))} <code dir="ltr">${escapeHtml(r.service_account_email)}</code></div>` : '');
  } catch (err) {
    box.innerHTML = `<i class="fa-solid fa-circle-xmark st-bad"></i> <span class="no-i18n">${escapeHtml(err.message)}</span>`;
  }
});

// Delete (conversations, customers, comments) and Excel export.
async function deleteItem(url) {
  try {
    const data = await (await fetch(url, { method: 'DELETE' })).json();
    showToast(data.message || (data.success ? tr('Deleted', 'تم الحذف') : tr('Delete failed', 'فشل الحذف')), data.success ? 'success' : 'error');
    return data.success;
  } catch (err) {
    showToast(tr('Delete failed', 'فشل الحذف'), 'error');
    return false;
  }
}

document.getElementById('btn-delete-chat')?.addEventListener('click', async () => {
  const conv = conversations.find(c => c.id === activeConvId);
  if (!conv) return;
  const cname = conv.customer_name || tr('Customer', 'العميل');
  if (!confirm(tr(`Delete conversation with "${cname}" and all its messages permanently? This cannot be undone.`, `حذف محادثة «${cname}» وكل رسائلها وبياناتها نهائياً؟ لا يمكن التراجع عن الحذف.`))) return;
  if (!(await deleteItem(`/api/conversations/${encodeURIComponent(conv.id)}`))) return;
  activeConvId = null;
  document.querySelector('.inbox-layout')?.classList.remove('chat-open');
  document.getElementById('btn-delete-chat').style.display = 'none';
  document.getElementById('active-chat-name').classList.remove('no-i18n');
  document.getElementById('active-chat-name').textContent = tr('Select a conversation', 'اختر محادثة لعرضها');
  document.getElementById('active-chat-channel').textContent = '-';
  document.getElementById('active-chat-badge-area').innerHTML = '';
  document.getElementById('chat-messages').innerHTML = `
    <div class="chat-empty-state">
      <div class="chat-empty-icon"><i class="fa-regular fa-comments"></i></div>
      <h4>${escapeHtml(tr('Select a conversation', 'اختر محادثة لعرضها'))}</h4>
      <p>${escapeHtml(tr('Pick a conversation from the list to view messages and qualification details.', 'اختر محادثة من القائمة للبدء أو اختبار النظام'))}</p>
    </div>`;
  loadConversations();
});

document.addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del-comment]');
  if (del) {
    if (!confirm(tr('Delete this comment from the log permanently?', 'حذف هذا التعليق من السجل نهائياً؟'))) return;
    if (await deleteItem(`/api/comments/${encodeURIComponent(del.dataset.delComment)}`)) loadComments();
    return;
  }
  const exp = e.target.closest('[data-export]');
  if (exp) {
    const lang = window.atleadI18n?.lang || (localStorage.getItem('atlead_lang') === 'ar' ? 'ar' : 'en');
    const link = document.createElement('a');
    link.href = `/api/export?scope=${encodeURIComponent(exp.dataset.export)}&lang=${lang}`;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
});

// ---------------- Phone app shell
function isPhone() { return window.matchMedia('(max-width: 900px)').matches; }

document.querySelectorAll('.tabbar .tab[data-tab]').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

// Customer details as a bottom sheet inside a conversation.
const closeSheet = () => document.body.classList.remove('sheet-open');
document.getElementById('chat-info')?.addEventListener('click', () => document.body.classList.toggle('sheet-open'));
document.getElementById('sheet-close')?.addEventListener('click', closeSheet);
document.getElementById('sheet-backdrop')?.addEventListener('click', closeSheet);
document.getElementById('chat-back')?.addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// Tables become cards on phones: every cell carries its column name.
function labelTable(table) {
  const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
  table.querySelectorAll('tbody tr').forEach(trRow => {
    [...trRow.children].forEach((td, i) => { if (heads[i] && td.tagName === 'TD' && td.colSpan === 1) td.dataset.label = heads[i]; });
  });
}
document.querySelectorAll('table.data-table').forEach(table => {
  labelTable(table);
  const body = table.querySelector('tbody');
  if (body) new MutationObserver(() => labelTable(table)).observe(body, { childList: true });
});

// Short title follows the screen size.
window.matchMedia('(max-width: 900px)').addEventListener('change', () => switchTab(currentTab));
document.body.dataset.tab = currentTab;
renderTabTitle();
if (isPhone()) switchTab(currentTab);

// ---------------- AI voice call: result on the customer, link for staff
function renderSpeechReview(review) {
  if (!review) return '';
  const pace = review.estimated_wpm !== null && review.estimated_wpm !== undefined && Number.isFinite(Number(review.estimated_wpm))
    ? `${Math.round(Number(review.estimated_wpm))} ${tr('words/min (estimated)', 'كلمة/دقيقة تقريباً')}`
    : tr('Not available for this call', 'غير متاح لهذه المكالمة');
  const confidence = review.transcription_confidence_percent !== null && review.transcription_confidence_percent !== undefined && Number.isFinite(Number(review.transcription_confidence_percent))
    ? `${Math.round(Number(review.transcription_confidence_percent))}% (${Number(review.confidence_samples) || 0} ${tr('samples', 'عينات')})`
    : tr('Not supported in this browser/mode', 'غير متاح في هذا المتصفح أو الوضع');
  const measured = `${Number(review.measured_utterances) || 0}/${Number(review.customer_utterances) || 0}`;
  return `<div class="ai-call-review"><strong>${escapeHtml(tr('Voice review (estimates)', 'مراجعة الصوت (تقديرية)'))}</strong>
    <p><span class="muted">${escapeHtml(tr('Speaking pace:', 'سرعة الكلام:'))}</span> ${escapeHtml(pace)} <span class="muted">(${escapeHtml(measured)} ${escapeHtml(tr('measured customer turns', 'ردود عميل مقاسة'))})</span></p>
    <p><span class="muted">${escapeHtml(tr('Speech-recognition confidence:', 'ثقة التفريغ الآلي:'))}</span> ${escapeHtml(confidence)}</p>
    <small class="muted">${escapeHtml(tr('Recognition confidence is not a pronunciation score. Pronunciation clarity cannot be reliably assessed from the current transcript-only review.', 'ثقة التفريغ ليست درجة وضوح للنطق؛ لا يتوفر حالياً تقييم موثوق للنطق من مراجعة النص فقط.'))}</small>
  </div>`;
}

function renderAiCall(conv) {
  const box = document.getElementById('side-ai-call-box');
  if (!box) return;
  box.style.display = conv.ai_call_status ? '' : 'none';
  if (!conv.ai_call_status) return;
  const status = {
    offered: tr('Link sent to the customer', 'أُرسل الرابط للعميل'),
    in_progress: tr('Call in progress', 'المكالمة جارية'),
    completed: tr('Call completed', 'تمت المكالمة')
  }[conv.ai_call_status] || conv.ai_call_status;
  const facts = [
    [tr('Company', 'الشركة'), conv.company_name],
    [tr('Role', 'المسمى'), conv.job_title],
    [tr('City', 'المدينة'), conv.location],
    [tr('Team size', 'حجم الفريق'), conv.team_size],
    [tr('Monthly volume', 'الحجم الشهري'), conv.monthly_volume],
    [tr('Channels', 'القنوات'), conv.channels_used],
    [tr('Current tools', 'الأدوات الحالية'), conv.current_tools],
    [tr('Goals', 'الأهداف'), conv.goals],
    [tr('Budget', 'الميزانية'), conv.budget],
    [tr('Timeline', 'الإطار الزمني'), conv.timeline],
    [tr('Decision maker', 'صاحب القرار'), conv.decision_maker]
  ].filter(([, v]) => v);
  document.getElementById('side-ai-call').innerHTML = `
    <div class="ai-call-head"><strong>${escapeHtml(status)}</strong>${conv.ai_call_qualified === true ? `<span class="badge-pill success">${escapeHtml(tr('Qualified to buy', 'مؤهل للشراء'))}</span>` : conv.ai_call_qualified === false ? `<span class="badge-pill warning">${escapeHtml(tr('Not qualified yet', 'غير مؤهل حالياً'))}</span>` : ''}</div>
    ${conv.ai_call_summary ? `<p class="no-i18n bidi-text">${escapeHtml(conv.ai_call_summary)}</p>` : ''}
    ${conv.ai_call_next_step ? `<p><span class="muted">${escapeHtml(tr('Next step:', 'الخطوة التالية:'))}</span> <span class="no-i18n bidi-text">${escapeHtml(conv.ai_call_next_step)}</span></p>` : ''}
    ${renderSpeechReview(conv.ai_call_speech_review)}
    ${facts.length ? `<dl>${facts.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd class="no-i18n bidi-text">${escapeHtml(v)}</dd>`).join('')}</dl>` : ''}
    ${conv.ai_call_token && conv.ai_call_status === 'completed' ? `<details data-call="${escapeHtml(conv.ai_call_token)}"><summary>${escapeHtml(tr('Call transcript', 'نص المكالمة'))}</summary><div class="ai-call-transcript">${escapeHtml(tr('Loading...', 'جاري التحميل...'))}</div></details>` : ''}`;
  document.querySelector('#side-ai-call details')?.addEventListener('toggle', async (e) => {
    const d = e.target;
    if (!d.open || d.dataset.loaded) return;
    d.dataset.loaded = '1';
    try {
      const r = await (await fetch(`/api/calls/${encodeURIComponent(d.dataset.call)}`)).json();
      const review = conv.ai_call_speech_review || r.call?.speech_review;
      const reviewHtml = conv.ai_call_speech_review ? '' : renderSpeechReview(review);
      d.querySelector('.ai-call-transcript').innerHTML = (r.call?.transcript || []).map(l =>
        `<p><b>${escapeHtml(l.role === 'assistant' ? tr('Assistant', 'المساعد') : tr('Customer', 'العميل'))}:</b> <span class="no-i18n bidi-text">${escapeHtml(l.text)}</span>${l.role === 'customer' && l.speech_review?.estimated_wpm !== null && l.speech_review?.estimated_wpm !== undefined ? `<small class="muted"> — ${escapeHtml(`${Math.round(Number(l.speech_review.estimated_wpm))} ${tr('words/min estimated', 'كلمة/دقيقة تقريباً')}`)}</small>` : ''}</p>`).join('') || escapeHtml(tr('No transcript.', 'لا يوجد نص.'));
      if (reviewHtml) d.querySelector('.ai-call-transcript').insertAdjacentHTML('afterbegin', reviewHtml);
    } catch { d.querySelector('.ai-call-transcript').textContent = tr('Could not load transcript.', 'تعذّر تحميل النص.'); }
  });
}

document.getElementById('btn-call-link')?.addEventListener('click', async () => {
  if (!activeConvId) return;
  try {
    const r = await (await fetch(`/api/conversations/${encodeURIComponent(activeConvId)}/call-link`, { method: 'POST' })).json();
    if (!r.success) return showToast(r.message || tr('Could not create link', 'تعذّر إنشاء الرابط'), 'error');
    try { await navigator.clipboard.writeText(r.url); showToast(tr('Call link copied', 'تم نسخ رابط المكالمة'), 'success'); }
    catch { prompt(tr('Call link:', 'رابط المكالمة:'), r.url); }
  } catch { showToast(tr('Could not create link', 'تعذّر إنشاء الرابط'), 'error'); }
});

// AI phone line: save first, then check Twilio and show the carrier forwarding codes.
document.getElementById('btn-phone-connect')?.addEventListener('click', async () => {
  const box = document.getElementById('phone-result');
  box.innerHTML = `<span style="color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> ${escapeHtml(tr('Saving and connecting...', 'جاري الحفظ والربط...'))}</span>`;
  try {
    // Save just this card first (the token stays untouched if it is still the masked value).
    await fetch('/api/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone_ai: {
        enabled: document.getElementById('phone-enabled').checked,
        twilio_account_sid: document.getElementById('phone-sid').value.trim(),
        twilio_auth_token: document.getElementById('phone-token').value,
        twilio_number: document.getElementById('phone-number').value.trim(),
        transfer_number: document.getElementById('phone-transfer').value.trim(),
        transfer_timeout: Number(document.getElementById('phone-timeout').value) || 15,
        mode: document.getElementById('phone-mode').value,
        voice: document.getElementById('phone-voice').value,
        announce_transcript: document.getElementById('phone-announce').checked
      } })
    });
  } catch { /* the check below reports what is missing */ }
  try {
    const r = await (await fetch('/api/phone/connect', { method: 'POST' })).json();
    const c = r.codes;
    const row = (x) => `<div><span class="no-i18n">${escapeHtml(x.label)}</span><code dir="ltr">${escapeHtml(x.code)}</code></div>`;
    box.innerHTML = `${r.success ? '<i class="fa-solid fa-circle-check st-ok"></i>' : '<i class="fa-solid fa-circle-xmark st-bad"></i>'} <span class="no-i18n">${escapeHtml(r.message || '')}</span>`
      + (c ? `<div class="phone-codes"><p>${escapeHtml(tr('Dial this code from your phone (Jordanian line) and press call to turn on forwarding:', 'اطلب هذا الكود من هاتفك (الخط الأردني) واضغط اتصال لتفعيل التحويل:'))}</p>
        ${row(c.main)}
        ${c.alternatives.length ? `<p style="margin-top: 6px;">${escapeHtml(tr('Or one case at a time:', 'أو كل حالة على حدة:'))}</p>${c.alternatives.map(row).join('')}` : ''}
        ${row(c.cancel)}</div>` : '');
  } catch (err) {
    box.innerHTML = `<i class="fa-solid fa-circle-xmark st-bad"></i> <span class="no-i18n">${escapeHtml(err.message)}</span>`;
  }
});

// ---------------- Google Calendar: connect with the engineer's Google sign-in
function renderCalendarConnect(cal) {
  const box = document.getElementById('cal-connect-status');
  if (!box) return;
  const connected = !!cal.oauth_email;
  box.innerHTML = connected
    ? `<i class="fa-solid fa-circle-check st-ok"></i> ${escapeHtml(tr('Connected to', 'مربوط بحساب'))} <b dir="ltr" class="no-i18n">${escapeHtml(cal.oauth_email)}</b>${cal.oauth_connected_at ? ` ${escapeHtml(tr('since', 'منذ'))} ${escapeHtml(new Date(cal.oauth_connected_at).toLocaleDateString(uiLocale()))}` : ''}`
    : `<i class="fa-solid fa-circle-xmark st-bad"></i> ${escapeHtml(tr('Not connected', 'غير مربوط'))}`;
  document.getElementById('btn-cal-disconnect').style.display = connected ? '' : 'none';
}

async function calendarConnectLink() {
  // Save the email and Google keys first (the secret stays untouched if it is still the masked value).
  await fetch('/api/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ calendar: {
      calendar_id: document.getElementById('cal-id').value.trim(),
      google_client_id: document.getElementById('cal-client-id').value.trim(),
      google_client_secret: document.getElementById('cal-client-secret').value
    } })
  });
  const r = await (await fetch('/api/calendar/connect-link', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: document.getElementById('cal-id').value.trim() })
  })).json();
  if (!r.success) {
    showToast(r.message || tr('Could not create connect link', 'تعذّر إنشاء رابط الربط'), 'error');
    document.querySelector('.cal-oauth-setup')?.setAttribute('open', '');
    return null;
  }
  return r.link;
}

document.getElementById('btn-cal-connect')?.addEventListener('click', async () => {
  const link = await calendarConnectLink();
  if (link) { window.open(link, '_blank', 'noopener'); showToast(tr('Sign in with the engineer account and click "Allow", then come back here.', 'سجّل الدخول بحساب المهندس واضغط «السماح»، ثم ارجع هنا.'), 'info'); }
});
document.getElementById('btn-cal-link')?.addEventListener('click', async () => {
  const link = await calendarConnectLink();
  if (!link) return;
  try { await navigator.clipboard.writeText(link); showToast(tr('Connect link copied — send it to the engineer (valid for 2 hours)', 'تم نسخ رابط الربط — أرسله للمهندس (صالح لمدة ساعتين)'), 'success'); }
  catch { prompt(tr('Connect link:', 'رابط الربط:'), link); }
});
document.getElementById('btn-cal-disconnect')?.addEventListener('click', async () => {
  if (!confirm(tr('Disconnect engineer calendar? Auto-booking will stop until reconnected.', 'فصل تقويم المهندس؟ سيتوقف الحجز التلقائي حتى يُربط من جديد.'))) return;
  await fetch('/api/calendar/disconnect', { method: 'POST' });
  showToast(tr('Calendar disconnected', 'تم فصل التقويم'), 'success');
  loadSettings();
});
// Coming back to the tab after connecting → refresh the status.
document.addEventListener('visibilitychange', () => { if (!document.hidden && currentTab === 'settings') loadSettings(); });

// Re-render dynamic views seamlessly when switching EN ⇄ AR.
window.addEventListener('atlead:langchange', () => {
  renderTabTitle();
  if (lastSettings) updateNavbarPills(lastSettings);
  if (currentTab === 'inbox') {
    renderConversationList();
    if (activeConvId) selectConversation(activeConvId);
  }
  if (currentTab === 'home') window.renderHome?.();
  if (lastLeads && currentTab === 'crm') renderLeadsTable(lastLeads);
  if (lastComments && currentTab === 'comments') renderCommentsTable(lastComments);
  if (lastKnowledge && currentTab === 'knowledge') renderKnowledge(lastKnowledge);
  if (lastSettings && currentTab === 'settings') {
    renderNotifyRecipients();
    renderTeam();
    renderCalendarConnect(lastSettings.calendar || {});
    loadBackupInfo();
    loadSupabaseSyncStatus();
  }
  document.querySelectorAll('table.data-table').forEach(labelTable);
});

// ---------------- Human Approval Gate & Live Agent Simulator
let simConvId = null;
let simBusy = false;

document.getElementById('btn-approve-handoff')?.addEventListener('click', () => resolveConversationApproval(activeConvId, 'approved'));
document.getElementById('btn-reject-handoff')?.addEventListener('click', () => resolveConversationApproval(activeConvId, 'rejected'));

function updateSimulatorTelemetry(data) {
  const conv = data?.conversation || {};
  document.getElementById('sim-meta-stage').textContent = conv.lead_stage || 'new';
  document.getElementById('sim-meta-prob').textContent = `${Number(conv.interest_score) || 0}%`;
  document.getElementById('sim-meta-class').textContent = conv.classification || 'Cold';

  const simAppBox = document.getElementById('sim-approval-box');
  if (simAppBox) {
    const st = conv.approval_status || (conv.handoff_at ? 'pending' : null);
    simAppBox.style.display = st ? 'grid' : 'none';
    simAppBox.classList.remove('is-approved', 'is-rejected');
    if (st === 'approved') {
      simAppBox.classList.add('is-approved');
      document.getElementById('sim-approval-desc').textContent = tr('Human approval confirmed', 'تمت الموافقة البشرية وتأكيد التحويل');
      document.getElementById('sim-approval-actions').style.display = 'none';
    } else if (st === 'rejected') {
      simAppBox.classList.add('is-rejected');
      document.getElementById('sim-approval-desc').textContent = tr('Handoff rejected — returned to bot', 'تم رفض التحويل وإعادة المحادثة للمتابعة الآلية');
      document.getElementById('sim-approval-actions').style.display = 'none';
    } else if (st) {
      document.getElementById('sim-approval-desc').textContent = tr('Awaiting human approval for sales handoff', 'بانتظار موافقة الموظف على التحويل أو الحجز');
      document.getElementById('sim-approval-actions').style.display = 'flex';
    }
  }

  const traceList = document.getElementById('sim-trace-list');
  if (!traceList) return;
  const trace = data?.agent_trace || conv.last_agent_trace;
  const tools = data?.tools_executed || trace?.tools_used || [];
  if (!trace && !tools.length) return;
  const badges = tools.map(t => `<span class="sim-tool-badge no-i18n">${escapeHtml(t)}</span>`).join('');
  const stepsHtml = (trace?.steps || []).map(s => `
    <div class="sim-trace-item">
      <strong class="no-i18n">${escapeHtml(s.tool || s.action || 'step')}</strong>
      <span class="no-i18n">${escapeHtml(s.summary || s.thought || '')}</span>
    </div>
  `).join('');
  traceList.innerHTML = `<div class="sim-trace-tools">${badges}</div>${stepsHtml}`;
}

function appendSimMessage(sender, text, trace) {
  const box = document.getElementById('sim-messages');
  if (!box) return;
  box.querySelector('.sim-empty')?.remove();
  const row = document.createElement('div');
  row.className = `msg-row ${sender}`;
  row.innerHTML = `
    <div class="msg-bubble">
      <span class="msg-text no-i18n bidi-text">${formatSafeLinks(text)}</span>
      ${sender === 'bot' ? renderAgentTraceHtml(trace) : ''}
    </div>
  `;
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
}

async function sendSimulatorMessage(rawText) {
  const text = String(rawText || '').trim();
  if (!text || simBusy) return;
  simBusy = true;
  const sendBtn = document.getElementById('btn-sim-send');
  if (sendBtn) sendBtn.disabled = true;
  appendSimMessage('customer', text);
  try {
    const res = await fetch('/api/simulator/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, conversation_id: simConvId })
    });
    const data = await res.json();
    if (!data.success) {
      showToast(data.message || tr('Simulation error', 'تعذّرت المحاكاة'), 'error');
      return;
    }
    simConvId = data.conversation?.id || simConvId;
    if (data.reply) appendSimMessage('bot', data.reply, data.agent_trace);
    updateSimulatorTelemetry(data);
    await loadConversations();
    if (simConvId) selectConversation(simConvId, { open: false });
  } catch {
    showToast(tr('Could not reach simulator endpoint', 'تعذّر الاتصال بخدمة المحاكاة'), 'error');
  } finally {
    simBusy = false;
    if (sendBtn) sendBtn.disabled = false;
  }
}

document.getElementById('btn-open-simulator')?.addEventListener('click', () => {
  const modal = document.getElementById('modal-simulator');
  if (modal) modal.style.display = 'flex';
  document.getElementById('sim-input')?.focus();
});

document.getElementById('btn-sim-close')?.addEventListener('click', () => {
  const modal = document.getElementById('modal-simulator');
  if (modal) modal.style.display = 'none';
});

document.getElementById('btn-sim-reset')?.addEventListener('click', () => {
  simConvId = null;
  const box = document.getElementById('sim-messages');
  if (box) box.innerHTML = `<div class="sim-empty">${escapeHtml(tr('Choose a scenario above or type any new customer message below to watch the agent act step-by-step.', 'اختر سيناريو جاهزاً بالأعلى أو اكتب أي رسالة عميل جديدة لمتابعة خطوات الوكيل:'))}</div>`;
  document.getElementById('sim-meta-stage').textContent = 'new';
  document.getElementById('sim-meta-prob').textContent = '-';
  document.getElementById('sim-meta-class').textContent = '-';
  document.getElementById('sim-approval-box').style.display = 'none';
  document.getElementById('sim-trace-list').innerHTML = `<span style="color: var(--text-muted); font-size: 13px;">${escapeHtml(tr('No agent steps executed yet.', 'لم تُنفّذ خطوات وكيل بعد.'))}</span>`;
});

document.getElementById('sim-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('sim-input');
  const val = input?.value || '';
  if (input) input.value = '';
  sendSimulatorMessage(val);
});

document.querySelectorAll('.sim-preset-btn').forEach(btn => {
  btn.addEventListener('click', () => sendSimulatorMessage(btn.dataset.prompt || ''));
});

document.getElementById('btn-sim-approve')?.addEventListener('click', async () => {
  const data = await resolveConversationApproval(simConvId, 'approved');
  if (data) updateSimulatorTelemetry({ conversation: data.conversation });
});

document.getElementById('btn-sim-reject')?.addEventListener('click', async () => {
  const data = await resolveConversationApproval(simConvId, 'rejected');
  if (data) updateSimulatorTelemetry({ conversation: data.conversation });
});
