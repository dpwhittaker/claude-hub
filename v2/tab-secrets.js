// Hub v2 — the Secrets tab (V106): the list of stored keys on one side, one
// secret on the other. A value is fetched only when you ask to see, copy or
// edit it, so opening the tab puts nothing sensitive on screen.
(function () {
  'use strict';
  const Hub = window.Hub;
  const { el, api, toast } = Hub;

  const urlFor = (key) => '/secret/' + key.split('/').map(encodeURIComponent).join('/');

  async function readValue(key) {
    const r = await fetch(urlFor(key), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 404 ? 'no such secret' : 'read failed (' + r.status + ')');
    return r.text();
  }
  async function writeValue(key, value, note) {
    const r = await fetch(urlFor(key) + '?note=' + encodeURIComponent(note || ''), { method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: value });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'save failed (' + r.status + ')');
    return data;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    const ta = el('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text; document.body.append(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }

  Hub.registerKind('secrets', {
    icon: 'key',
    title: () => 'Secrets',
    mount(tab, root, ctx) {
      let items = [];
      let selected = null;      // a key, '' for the new-secret form, null for nothing
      let filter = '';
      let dirty = false;
      let lastProject = '';     // what the New form's project dropdown starts on
      const setDirty = (d) => { dirty = !!d; ctx.setDirty(dirty); };

      const search = el('input', { class: 'inp', type: 'search', placeholder: 'Filter keys', 'aria-label': 'Filter keys', oninput: () => { filter = search.value.trim().toLowerCase(); renderList(); } });
      const count = el('span', { class: 'hint' });
      const bar = el('div', { class: 'tabbar' }, search, count, el('span', { class: 'spacer' }),
        el('button', { class: 'btn', title: 'New secret', onclick: () => select('') }, Hub.icon('key'), ' New'),
        el('button', { class: 'btn muted', title: 'Refresh', onclick: () => load() }, Hub.icon('refresh')));
      const listEl = el('ul', { class: 'rows' });
      const detail = el('div', { class: 'secret-detail' });
      const wrap = el('div', { class: 'secrets' }, el('div', { class: 'secret-list' }, listEl), detail);
      root.append(el('div', { class: 'filetab' }, bar, wrap));

      async function load() {
        try {
          const d = await api('/api/v2/secrets');
          items = d.secrets;
          count.textContent = items.length + (items.length === 1 ? ' secret' : ' secrets') + (d.keySource === 'key-file' ? ' · key file' : '');
          count.title = d.keySource === 'systemd-credential' ? 'Master key held by systemd' : d.keySource === 'key-file' ? 'Master key is a file beside the store' : '';
          if (selected && !items.some((s) => s.key === selected)) { selected = null; renderDetail(); }
          renderList();
        } catch (e) {
          listEl.replaceChildren(el('li', { class: 'err' }, e.message));
        }
      }

      function renderList() {
        listEl.innerHTML = '';
        const shown = items.filter((s) => !filter || s.key.toLowerCase().includes(filter) || (s.note || '').toLowerCase().includes(filter));
        if (!shown.length) listEl.append(el('li', { class: 'empty-note' }, items.length ? 'nothing matches' : 'no secrets yet'));
        let group = null;
        for (const s of shown) {
          const slash = s.key.indexOf('/');
          const g = slash < 0 ? '' : s.key.slice(0, slash);
          if (g !== group) { group = g; listEl.append(el('li', { class: 'group' }, g || 'no prefix')); }
          listEl.append(el('li', { class: 'row' + (s.key === selected ? ' sel' : ''), title: s.key, onclick: () => select(s.key) },
            el('span', { class: 'ico-key' }, Hub.icon('key')),
            el('span', { class: 'main' }, el('span', { class: 't mono' }, slash < 0 ? s.key : s.key.slice(slash + 1)),
              el('span', { class: 's' }, Hub.fmtSize(s.size) + ' · ' + Hub.fmtAgo(Date.parse(s.updatedAt)) + (s.note ? ' · ' + s.note : '')))));
        }
      }

      async function select(key) {
        if (key === selected) return;
        if (dirty && !(await Hub.confirm('Discard unsaved changes?', null, 'Discard', true))) return;
        setDirty(false);
        if (key && key.includes('/')) lastProject = key.slice(0, key.indexOf('/'));
        selected = key;
        renderList();
        renderDetail();
      }

      function renderDetail() {
        detail.innerHTML = '';
        wrap.classList.toggle('has-detail', selected !== null);
        if (selected === null) { detail.append(el('div', { class: 'empty-note' }, 'Pick a secret, or make a new one.')); return; }
        const isNew = selected === '';
        const rec = isNew ? null : items.find((s) => s.key === selected);
        if (!isNew && !rec) return;
        // A new secret's key = a project picked from the folders under
        // ~/projects (plus any prefix already in use) + a typed name.
        const projectSel = el('select', { class: 'sel mono', 'aria-label': 'Project' }, el('option', { value: lastProject }, lastProject || 'loading…'));
        const keyInp = el('input', { class: 'inp mono', type: 'text', placeholder: 'API_KEY', spellcheck: false, autocapitalize: 'off', autocomplete: 'off' });
        const newKey = () => { const n = keyInp.value.trim().replace(/^\/+/, ''); return n ? (projectSel.value ? projectSel.value + '/' : '') + n : ''; };
        if (isNew) {
          projectSel.addEventListener('change', () => { lastProject = projectSel.value; });
          api('/api/v2/fs/list?path=').catch(() => ({ entries: [] })).then((d) => {
            const names = new Set(d.entries.filter((e) => e.kind === 'dir' && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(e.name)).map((e) => e.name));
            for (const s of items) if (s.key.includes('/')) names.add(s.key.slice(0, s.key.indexOf('/')));
            const sorted = [...names].sort((a, b) => a.localeCompare(b));
            if (!names.has(lastProject)) lastProject = sorted[0] || '';
            projectSel.replaceChildren(...sorted.map((n) => el('option', { value: n }, n)), el('option', { value: '' }, '(no project)'));
            projectSel.value = lastProject;
          });
        }
        const valueTa = el('textarea', { class: 'inp mono', rows: 6, spellcheck: false, autocapitalize: 'off', autocomplete: 'off', placeholder: isNew ? 'the value' : '' });
        const noteInp = el('input', { class: 'inp', type: 'text', placeholder: 'what it is, where it came from', value: isNew ? '' : rec.note || '' });
        const hiddenNote = el('div', { class: 'secret-hidden' }, isNew ? '' : 'hidden · ' + Hub.fmtSize(rec.size));
        const status = el('span', { class: 'hint' });
        let shown = isNew;
        let original = '';
        const paintShown = () => { valueTa.hidden = !shown; hiddenNote.hidden = shown; reveal.replaceChildren(Hub.icon('eye'), shown ? ' Hide' : ' Show'); };
        const reveal = el('button', { class: 'btn muted', onclick: async () => {
          if (shown) {
            if (valueTa.value !== original && !(await Hub.confirm('Hide and drop your edit?', null, 'Drop it', true))) return;
            shown = false; valueTa.value = ''; original = ''; markDirty(); paintShown(); return;
          }
          try { original = await readValue(rec.key); valueTa.value = original; shown = true; paintShown(); }
          catch (e) { toast(e.message, true); }
        } });
        const copy = el('button', { class: 'btn muted', title: 'Copy the value', onclick: async () => {
          try { toast((await copyText(shown ? valueTa.value : await readValue(rec.key))) ? 'value copied' : 'copy failed', false); }
          catch (e) { toast(e.message, true); }
        } }, Hub.icon('copy'), ' Copy');
        const copyUrl = el('button', { class: 'btn muted', title: 'Copy the URL that returns this value', onclick: async () => {
          toast((await copyText(location.origin + urlFor(rec.key))) ? 'URL copied' : 'copy failed');
        } }, Hub.icon('globe'), ' Copy URL');
        const save = el('button', { class: 'btn', onclick: doSave }, isNew ? 'Create' : 'Save');
        const del = el('button', { class: 'btn danger', onclick: doDelete }, Hub.icon('trash'), ' Delete');
        function markDirty() {
          setDirty(isNew ? !!(keyInp.value || valueTa.value || noteInp.value) : (shown && valueTa.value !== original) || noteInp.value !== (rec.note || ''));
          save.disabled = !dirty;
        }
        for (const inp of [keyInp, valueTa, noteInp]) inp.addEventListener('input', markDirty);

        async function doSave() {
          const key = isNew ? newKey() : rec.key;
          if (!key) { toast('give it a name', true); return; }
          if (isNew && items.some((s) => s.key === key) && !(await Hub.confirm('Replace "' + key + '"?', 'A secret with this key already exists.', 'Replace', true))) return;
          save.disabled = true;
          try {
            // A note-only change re-seals the value it already has.
            const value = shown ? valueTa.value : await readValue(key);
            await writeValue(key, value, noteInp.value.trim());
            setDirty(false);
            toast((isNew ? 'created ' : 'saved ') + key);
            selected = key;
            await load();
            renderDetail();
          } catch (e) { toast(e.message, true); save.disabled = false; }
        }
        async function doDelete() {
          if (!(await Hub.confirm('Delete "' + rec.key + '"?', 'The value is removed from the store. Anything fetching ' + urlFor(rec.key) + ' gets a 404. This cannot be undone.', 'Delete', true))) return;
          try {
            await api(urlFor(rec.key), { method: 'DELETE' });
            setDirty(false);
            toast('deleted ' + rec.key);
            selected = null;
            await load();
            renderDetail();
          } catch (e) { toast(e.message, true); }
        }

        Hub.append(detail,
          el('div', { class: 'secret-head' },
            el('button', { class: 'btn muted back', title: 'Back to the list', onclick: () => select(null) }, '‹ Keys'),
            el('h2', null, isNew ? 'New secret' : rec.key)),
          isNew ? el('label', { class: 'field' }, el('span', null, 'Project'), projectSel) : null,
          isNew ? el('label', { class: 'field' }, el('span', null, 'Name — letters, digits, _ . -'), keyInp) : null,
          el('div', { class: 'field' }, el('span', null, 'Value'), hiddenNote, valueTa),
          el('label', { class: 'field' }, el('span', null, 'Note'), noteInp),
          el('div', { class: 'buttons' }, isNew ? null : reveal, isNew ? null : copy, isNew ? null : copyUrl, el('span', { class: 'spacer' }), status, isNew ? null : del, save),
          isNew ? null : el('p', { class: 'hint' }, 'Updated ' + new Date(rec.updatedAt).toLocaleString() + ' · created ' + new Date(rec.createdAt).toLocaleString()),
          isNew ? null : el('pre', { class: 'secret-how' }, 'curl -s ' + location.origin + urlFor(rec.key) + '\ncurl -s --data-binary @file ' + location.origin + urlFor(rec.key)));
        save.disabled = true;
        paintShown();
        if (isNew) setTimeout(() => keyInp.focus(), 0);
      }

      renderDetail();
      load();
      return { refresh: load, onShow: () => { if (!dirty) load(); } };
    },
  });
})();
