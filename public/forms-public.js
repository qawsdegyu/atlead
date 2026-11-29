(() => {
  const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).at(-1) || '');
  const copy = {
    ar: { loading:'جاري تجهيز النموذج…', eyebrow:'atlead • تواصل ذكي', privacy:'إجاباتك تُحفظ في سجل العميل وتُستخدم ليرد عليك مساعد atlead وفق المعلومات التي شاركتها.', chatEyebrow:'atlead AI • معك خطوة بخطوة', chatIntro:'استلمت إجاباتك. المساعد قرأها وسيكمل معك من حيث وصلت، بدون إعادة الأسئلة التي أجبت عنها.', send:'إرسال', sending:'جاري الإرسال…', failed:'تعذر الإرسال. جرّب مرة ثانية.', required:'هذا الحقل مطلوب.', invalid:'تحقق من الإجابة وحاول مجدداً.', invalidSession:'انتهت جلسة المحادثة. أعد تعبئة النموذج لبدء محادثة جديدة.', placeholder:'اكتب رسالتك…', title:'نموذج تواصل', other:'English', number:'رقم', select:'اختر إجابة', genericDone:'وصلت إجاباتك' },
    en: { loading:'Loading your form…', eyebrow:'atlead • smart consultation', privacy:'Your answers are saved to your customer record so atlead AI can reply using the information you shared.', chatEyebrow:'atlead AI • here to help', chatIntro:'Your answers are in. The assistant has read them and will continue from here without repeating questions you already answered.', send:'Send', sending:'Sending…', failed:'Could not send. Please try again.', required:'This field is required.', invalid:'Check your answer and try again.', invalidSession:'This chat session expired. Please submit the form again to start a new chat.', placeholder:'Write a message…', title:'Contact form', other:'العربية', number:'Number', select:'Choose an answer', genericDone:'Your answers are in' }
  };
  const $ = (id) => document.getElementById(id);
  let lang = new URLSearchParams(location.search).get('lang') === 'en' || (!new URLSearchParams(location.search).has('lang') && /^en/i.test(navigator.language || '')) ? 'en' : 'ar';
  let form = null;
  let token = sessionStorage.getItem(`atlead-form:${slug}`) || '';
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labelFor = (field) => lang === 'en' ? (field.label_en || field.label) : (field.label || field.label_en);

  function applyLanguage() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.querySelectorAll('[data-copy]').forEach(el => { const key = el.dataset.copy; if (copy[lang][key]) el.textContent = copy[lang][key]; });
    $('lang-switch').textContent = copy[lang].other;
    $('chat-text').placeholder = copy[lang].placeholder;
    if (form) {
      $('form-title').textContent = (lang === 'en' ? form.title_en : form.title) || form.title_en || form.title;
      $('form-description').textContent = (lang === 'en' ? form.description_en : form.description) || '';
      $('form-submit').textContent = (lang === 'en' ? form.submit_label_en : form.submit_label) || copy[lang].send;
      $('done-title').textContent = (lang === 'en' ? form.success_title_en : form.success_title) || (lang === 'en' ? copy.en.genericDone : copy.ar.genericDone);
      drawFields();
    }
  }

  function drawFields() {
    const root = $('fields'); root.replaceChildren();
    for (const field of form.fields || []) {
      const label = document.createElement('label'); label.dataset.key = field.key;
      const title = labelFor(field);
      const titleEl = document.createElement('span'); titleEl.textContent = title + (field.required ? ' *' : '');
      label.append(titleEl);
      let input;
      if (field.type === 'textarea') { input = document.createElement('textarea'); input.rows = 3; }
      else if (field.type === 'select') {
        input = document.createElement('select');
        const first = document.createElement('option'); first.value = ''; first.textContent = copy[lang].select; input.append(first);
        (field.options || []).forEach(option => { const opt = document.createElement('option'); opt.value = option; opt.textContent = option; input.append(opt); });
      } else { input = document.createElement('input'); input.type = field.type === 'tel' ? 'tel' : field.type; if (field.type === 'tel') input.inputMode = 'tel'; }
      input.className = 'field-input'; input.name = field.key; input.maxLength = field.type === 'textarea' ? 1600 : 400; input.required = !!field.required;
      if (field.key === 'name') input.autocomplete = 'name';
      if (field.key === 'phone') { input.autocomplete = 'tel'; input.placeholder = lang === 'ar' ? '07X XXX XXXX' : '+962 7X XXX XXXX'; }
      if (field.type === 'number') { input.min = '0'; input.step = '1'; }
      if (field.type === 'email') input.autocomplete = 'email';
      label.append(input);
      const error = document.createElement('small'); error.className = 'field-error'; error.textContent = copy[lang].invalid; label.append(error);
      root.append(label);
    }
  }

  function addMessage(message) {
    const el = document.createElement('div'); el.className = `bubble ${message.sender === 'customer' ? 'customer' : 'bot'}`; el.textContent = message.content || '';
    $('messages').append(el); $('messages').scrollTop = $('messages').scrollHeight;
  }

  function showChat(messages = []) {
    $('loading').hidden = true; $('form-view').hidden = true; $('chat').style.display = 'block';
    $('messages').replaceChildren(); messages.forEach(addMessage); $('chat-text').focus();
  }

  async function request(path, { method='GET', body } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers['X-Form-Session'] = token;
    const response = await fetch(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(data.error || 'request_failed'); error.status = response.status; throw error; }
    return data;
  }

  $('lang-switch').addEventListener('click', () => { lang = lang === 'ar' ? 'en' : 'ar'; applyLanguage(); });
  $('lead-form').addEventListener('submit', async (event) => {
    event.preventDefault(); $('form-error').textContent = '';
    document.querySelectorAll('#fields label').forEach(label => label.classList.remove('invalid'));
    const submit = $('form-submit'); submit.disabled = true; submit.textContent = copy[lang].sending;
    const answers = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      const out = await request(`/api/public/forms/${encodeURIComponent(slug)}/submit`, { method:'POST', body:{ answers, lang } });
      token = out.token; sessionStorage.setItem(`atlead-form:${slug}`, token);
      showChat(out.messages || [{ sender:'bot', content:out.reply }]);
    } catch (error) {
      if (error.status === 400 && error.message === 'invalid_submission') $('form-error').textContent = copy[lang].invalid;
      else if (error.status === 400) {
        const errs = error.errors || {};
        document.querySelectorAll('#fields label').forEach(label => { if (errs[label.dataset.key]) label.classList.add('invalid'); });
        $('form-error').textContent = Object.keys(errs).length ? copy[lang].invalid : copy[lang].failed;
      } else $('form-error').textContent = copy[lang].failed;
    } finally { submit.disabled = false; submit.textContent = (lang === 'en' ? form.submit_label_en : form.submit_label) || copy[lang].send; }
  });

  $('chat-form').addEventListener('submit', async (event) => {
    event.preventDefault(); const input = $('chat-text'); const text = input.value.trim(); if (!text) return;
    addMessage({ sender:'customer', content:text }); input.value = ''; $('chat-error').textContent = ''; $('chat-send').disabled = true;
    $('typing').textContent = lang === 'en' ? 'atlead AI is replying…' : 'مساعد atlead بجهز الرد…';
    try {
      const out = await request(`/api/public/forms/${encodeURIComponent(slug)}/chat`, { method:'POST', body:{ text } });
      (out.messages || []).filter(m => m.sender === 'bot').forEach(addMessage);
    } catch (error) {
      $('chat-error').textContent = error.status === 401 ? copy[lang].invalidSession : copy[lang].failed;
      if (error.status === 401) { sessionStorage.removeItem(`atlead-form:${slug}`); token = ''; }
    } finally { $('typing').textContent = ''; $('chat-send').disabled = false; input.focus(); }
  });

  (async () => {
    try {
      const data = await request(`/api/public/forms/${encodeURIComponent(slug)}`);
      form = data.form; applyLanguage(); $('loading').hidden = true; $('form-view').hidden = false;
      if (token) {
        try { const session = await request(`/api/public/forms/${encodeURIComponent(slug)}/session`); if (session.messages?.length) showChat(session.messages); }
        catch { sessionStorage.removeItem(`atlead-form:${slug}`); token = ''; }
      }
    } catch {
      $('loading').textContent = lang === 'en' ? 'This form is unavailable. Please request an updated link.' : 'هذا النموذج غير متاح. اطلب رابطاً محدثاً من فريق atlead.';
    }
  })();
})();
