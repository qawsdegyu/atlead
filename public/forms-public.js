(() => {
  const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).at(-1) || '');
  const copy = {
    ar: {
      loading:'جاري تجهيز النموذج…', eyebrow:'atlead • تواصل ذكي',
      privacy:'تُحفظ إجاباتك في سجل العميل، وسيستخدمها مساعد atlead لإرسال متابعة لك عبر WhatsApp.',
      consent:'أوافق على استلام متابعة من مساعد atlead عبر WhatsApp بخصوص هذا الطلب.',
      consentRequired:'يرجى الموافقة على استلام متابعة WhatsApp لإكمال النموذج.',
      send:'إرسال', sending:'جاري الإرسال…', failed:'تعذر الإرسال. جرّب مرة ثانية.',
      required:'هذا الحقل مطلوب.', invalid:'تحقق من الإجابة وحاول مجدداً.',
      success:'تم تعبئة النموذج بنجاح', title:'نموذج تواصل', other:'English',
      number:'رقم', select:'اختر إجابة'
    },
    en: {
      loading:'Loading your form…', eyebrow:'atlead • smart consultation',
      privacy:'Your answers are saved to your customer record and atlead AI will use them to send you a WhatsApp follow-up.',
      consent:'I agree to receive a WhatsApp follow-up from atlead AI about this request.',
      consentRequired:'Please consent to a WhatsApp follow-up to submit this form.',
      send:'Send', sending:'Sending…', failed:'Could not submit. Please try again.',
      required:'This field is required.', invalid:'Check your answer and try again.',
      success:'Form submitted successfully', title:'Contact form', other:'العربية',
      number:'Number', select:'Choose an answer'
    }
  };
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let lang = params.get('lang') === 'en' || (!params.has('lang') && /^en/i.test(navigator.language || '')) ? 'en' : 'ar';
  let form = null;
  sessionStorage.removeItem(`atlead-form:${slug}`);
  const labelFor = (field) => lang === 'en' ? (field.label_en || field.label) : (field.label || field.label_en);

  function applyLanguage() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.querySelectorAll('[data-copy]').forEach(el => {
      const key = el.dataset.copy;
      if (copy[lang][key]) el.textContent = copy[lang][key];
    });
    $('lang-switch').textContent = copy[lang].other;
    if (form) {
      $('form-title').textContent = (lang === 'en' ? form.title_en : form.title) || form.title_en || form.title;
      $('form-description').textContent = (lang === 'en' ? form.description_en : form.description) || '';
      $('form-submit').textContent = (lang === 'en' ? form.submit_label_en : form.submit_label) || copy[lang].send;
      drawFields();
    }
    $('done-title').textContent = copy[lang].success;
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

  async function request(path, body) {
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(data.error || 'request_failed'); error.status = response.status; error.data = data; throw error; }
    return data;
  }

  $('lang-switch').addEventListener('click', () => { lang = lang === 'ar' ? 'en' : 'ar'; applyLanguage(); });
  $('lead-form').addEventListener('submit', async (event) => {
    event.preventDefault(); $('form-error').textContent = ''; $('consent-error').hidden = true;
    $('whatsapp-consent-row').classList.remove('invalid');
    document.querySelectorAll('#fields label').forEach(label => label.classList.remove('invalid'));
    if (!$('whatsapp-opt-in').checked) {
      $('whatsapp-consent-row').classList.add('invalid');
      $('consent-error').textContent = copy[lang].consentRequired;
      $('consent-error').hidden = false;
      $('whatsapp-opt-in').focus();
      return;
    }
    const submit = $('form-submit'); submit.disabled = true; submit.textContent = copy[lang].sending;
    const answers = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      await request(`/api/public/forms/${encodeURIComponent(slug)}/submit`, { answers, whatsapp_opt_in:true, lang });
      $('form-view').hidden = true;
      $('done').hidden = false;
      $('done-title').textContent = copy[lang].success;
      window.scrollTo({ top:0, behavior:'smooth' });
    } catch (error) {
      if (error.status === 400 && error.data?.error === 'invalid_submission') $('form-error').textContent = copy[lang].invalid;
      else if (error.status === 400) {
        const errs = error.data?.errors || {};
        document.querySelectorAll('#fields label').forEach(label => { if (errs[label.dataset.key]) label.classList.add('invalid'); });
        if (errs.whatsapp_opt_in) {
          $('whatsapp-consent-row').classList.add('invalid');
          $('consent-error').textContent = copy[lang].consentRequired;
          $('consent-error').hidden = false;
        }
        $('form-error').textContent = Object.keys(errs).length ? copy[lang].invalid : copy[lang].failed;
      } else $('form-error').textContent = copy[lang].failed;
    } finally { submit.disabled = false; submit.textContent = (lang === 'en' ? form.submit_label_en : form.submit_label) || copy[lang].send; }
  });

  (async () => {
    try {
      const data = await request(`/api/public/forms/${encodeURIComponent(slug)}`);
      form = data.form; applyLanguage(); $('loading').hidden = true; $('form-view').hidden = false;
    } catch {
      $('loading').textContent = lang === 'en' ? 'This form is unavailable. Please request an updated link.' : 'هذا النموذج غير متاح. اطلب رابطاً محدثاً من فريق atlead.';
    }
  })();
})();
