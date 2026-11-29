(() => {
  const tr = (en, ar) => (window.atleadI18n?.lang === 'ar' ? ar : en);
  const $ = (id) => document.getElementById(id);
  let forms = [];
  let editing = null;
  let draftFields = [];
  const defaultFields = () => [
    { id:'name', key:'name', label:'الاسم الكامل', label_en:'Full name', type:'text', required:true, options:[] },
    { id:'phone', key:'phone', label:'رقم واتساب', label_en:'WhatsApp number', type:'tel', required:true, options:[] },
    { id:'business_type', key:'business_type', label:'شو طبيعة شغلك أو نشاطك؟', label_en:'What does your business do?', type:'text', required:true, options:[] },
    { id:'inquiries_monthly', key:'inquiries_monthly', label:'تقريباً كم استفسار بيوصلك بالشهر؟', label_en:'About how many inquiries do you get per month?', type:'number', required:false, options:[] },
    { id:'challenge', key:'challenge', label:'شو أكبر تحدي بتواجهه؟', label_en:'What is your biggest challenge?', type:'textarea', required:true, options:[] },
    { id:'current_tools', key:'current_tools', label:'شو الأدوات اللي بتستخدمها حالياً؟', label_en:'Which tools do you use today?', type:'text', required:false, options:[] }
  ];
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const keyFromLabel = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'').slice(0,36);

  function resetEditor() {
    editing = null; draftFields = defaultFields();
    $('forms-editor-title').textContent = tr('New customer form', 'نموذج عميل جديد');
    $('forms-title').value = tr('atlead lead qualification', 'تأهيل عميل atlead');
    $('forms-description').value = tr('Tell us about your business and needs. After submitting, atlead AI will follow up with you on WhatsApp.', 'احكيلنا عن نشاطك واحتياجك. بعد الإرسال يوصلك رد مساعد atlead على WhatsApp.');
    $('forms-slug').value = '';
    drawFields();
  }

  function drawFields() {
    $('forms-fields').innerHTML = draftFields.map((field, index) => `
      <article class="form-builder-field" data-index="${index}">
        <div class="form-builder-field-head"><strong>${escape(field.label || field.label_en || tr('New field','حقل جديد'))}</strong><button type="button" class="btn btn-secondary btn-sm form-field-remove" data-index="${index}" ${['name','phone'].includes(field.key) ? 'disabled title="Required contact field"' : ''}><i class="fa-solid fa-trash"></i></button></div>
        <div class="grid-2">
          <label class="form-group"><span class="form-label">${tr('Question (Arabic)','السؤال (عربي)')}</span><input class="form-control" data-prop="label" value="${escape(field.label)}" maxlength="100"></label>
          <label class="form-group"><span class="form-label">${tr('Question (English)','السؤال (إنجليزي)')}</span><input class="form-control" data-prop="label_en" value="${escape(field.label_en)}" maxlength="100"></label>
        </div>
        <div class="form-builder-field-options">
          <label class="form-group"><span class="form-label">${tr('Answer type','نوع الإجابة')}</span><select class="form-control" data-prop="type">
            ${[['text','Short text'],['textarea','Long text'],['number','Number'],['email','Email'],['tel','Phone'],['select','Choose from list']].map(([v,l])=>`<option value="${v}" ${field.type===v?'selected':''}>${tr(l,({text:'نص قصير',textarea:'نص طويل',number:'رقم',email:'إيميل',tel:'هاتف',select:'اختيار من قائمة'})[v])}</option>`).join('')}
          </select></label>
          <label class="forms-required"><input type="checkbox" data-prop="required" ${field.required?'checked':''}> ${tr('Required','إلزامي')}</label>
        </div>
        ${field.type === 'select' ? `<label class="form-group"><span class="form-label">${tr('Options (one per line)','الخيارات (خيار في كل سطر)')}</span><textarea class="form-control" rows="3" data-prop="options">${escape((field.options||[]).join('\n'))}</textarea></label>` : ''}
      </article>`).join('');
    $('forms-fields').querySelectorAll('[data-prop]').forEach(control => control.addEventListener('input', () => {
      const field = draftFields[Number(control.closest('[data-index]').dataset.index)]; const prop = control.dataset.prop;
      field[prop] = control.type === 'checkbox' ? control.checked : control.value;
      if (prop === 'label' && !field.key.startsWith('field_') && !['name','phone','business_type','inquiries_monthly','challenge','current_tools','goals'].includes(field.key)) field.key = keyFromLabel(control.value) || field.key;
      if (prop === 'options') field.options = control.value.split(/\n+/).map(x=>x.trim()).filter(Boolean);
      const heading = control.closest('.form-builder-field')?.querySelector('strong'); if (heading && ['label','label_en'].includes(prop)) heading.textContent = field.label || field.label_en || tr('New field','حقل جديد');
    }));
    $('forms-fields').querySelectorAll('.form-field-remove').forEach(button => button.addEventListener('click', () => { draftFields.splice(Number(button.dataset.index),1); drawFields(); }));
  }

  function renderList() {
    const root = $('forms-list');
    if (!forms.length) {
      root.innerHTML = `<div class="forms-empty"><i class="fa-regular fa-rectangle-list"></i><strong>${tr('No shareable forms yet','ما في نماذج مشاركة لسه')}</strong><p>${tr('Create a lead form, then put its link in your reels, stories or messages.','أنشئ نموذج عميل وانشر رابطه على الريلز أو الستوري أو بالرسائل.')}</p></div>`;
      return;
    }
    root.innerHTML = forms.map(form => {
      const url = `${location.origin}/forms/${encodeURIComponent(form.slug)}`;
      return `<article class="forms-list-card"><div><strong>${escape(form.title)}</strong><small>${form.fields.length} ${tr('questions','أسئلة')} · /forms/${escape(form.slug)}</small><code dir="ltr">${escape(url)}</code></div><div class="forms-list-actions"><button type="button" class="btn btn-secondary btn-sm" data-copy-url="${escape(url)}"><i class="fa-regular fa-copy"></i> ${tr('Copy link','نسخ الرابط')}</button><a class="btn btn-secondary btn-sm" href="${escape(url)}" target="_blank" rel="noopener">${tr('Preview','معاينة')}</a><button type="button" class="btn btn-secondary btn-sm" data-edit="${escape(form.id)}">${tr('Edit','تعديل')}</button><button type="button" class="btn btn-secondary btn-sm btn-danger-ghost" data-delete="${escape(form.id)}" title="${tr('Delete form','حذف النموذج')}"><i class="fa-solid fa-trash"></i></button></div></article>`;
    }).join('');
    root.querySelectorAll('[data-copy-url]').forEach(button => button.onclick = async () => { try { await navigator.clipboard.writeText(button.dataset.copyUrl); showToast(tr('Form link copied','تم نسخ رابط النموذج'),'success'); } catch { prompt(tr('Copy this form link','انسخ رابط النموذج'),button.dataset.copyUrl); } });
    root.querySelectorAll('[data-edit]').forEach(button => button.onclick = () => edit(button.dataset.edit));
    root.querySelectorAll('[data-delete]').forEach(button => button.onclick = () => remove(button.dataset.delete));
  }

  async function load() {
    try { const out = await fetch('/api/forms').then(r=>r.json()); forms = out.forms || []; renderList(); }
    catch { $('forms-list').innerHTML = `<p class="form-hint">${tr('Could not load forms.','تعذر تحميل النماذج.')}</p>`; }
  }

  function edit(id) {
    const form = forms.find(item => item.id === id); if (!form) return;
    editing = form.id; draftFields = form.fields.map(field => ({...field, options:[...(field.options||[])]}));
    $('forms-editor-title').textContent = tr('Edit form','تعديل النموذج'); $('forms-title').value = form.title;
    $('forms-description').value = form.description || ''; $('forms-slug').value = form.slug; drawFields();
    $('forms-editor-card').scrollIntoView({behavior:'smooth',block:'start'});
  }

  async function remove(id) {
    if (!confirm(tr('Delete this form? Existing customer submissions stay saved.','حذف هذا النموذج؟ ستبقى إجابات العملاء السابقة محفوظة.'))) return;
    const response = await fetch(`/api/forms/${encodeURIComponent(id)}`,{method:'DELETE'}); const out = await response.json().catch(()=>({}));
    if (!response.ok || !out.success) return showToast(out.message || tr('Delete failed','فشل الحذف'),'error');
    await load(); if (editing === id) resetEditor(); showToast(tr('Form deleted','تم حذف النموذج'),'success');
  }

  $('forms-add-field').addEventListener('click', () => {
    const n = draftFields.length + 1; draftFields.push({id:`field_${n}`,key:`field_${n}`,label:'سؤالك الجديد',label_en:'Your question',type:'text',required:false,options:[]}); drawFields();
  });
  $('forms-new').addEventListener('click', resetEditor);
  $('forms-editor').addEventListener('submit', async (event) => {
    event.preventDefault();
    const payload = { ...(editing ? {id:editing} : {}), title:$('forms-title').value.trim(), description:$('forms-description').value.trim(), ...(editing ? {slug:$('forms-slug').value.trim()} : {}), fields:draftFields };
    const button = $('forms-save'); button.disabled = true;
    try {
      const response = await fetch('/api/forms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}); const out = await response.json();
      if (!response.ok || !out.success) throw new Error(out.message || tr('Could not save the form','تعذر حفظ النموذج'));
      await load(); edit(out.form.id); showToast(tr('Form saved. Copy its link to share it.','تم حفظ النموذج. انسخ رابطه لمشاركته.'),'success');
    } catch (error) { showToast(error.message || tr('Could not save the form','تعذر حفظ النموذج'),'error'); }
    finally { button.disabled = false; }
  });
  window.formsOpen = load;
  window.addEventListener('atlead:langchange', () => { renderList(); if (draftFields.length) drawFields(); });
  resetEditor();
})();
