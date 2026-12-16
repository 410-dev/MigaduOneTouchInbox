(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const LS = {
    get(k, d) { try { const v = localStorage.getItem('mot.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('mot.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
  };

  const state = {
    lang: LS.get('lang', (navigator.language || 'en').toLowerCase().startsWith('ko') ? 'ko' : 'en'),
    settings: null,
    sync: null,
    syncing: false,
    syncError: null,
    page: 0,
    method: 'password',
    mode: 'mailbox',
    authMode: 'login',
    lastRandom: '',
  };

  // ---------- i18n ----------
  function t(key, vars) {
    const dict = window.I18N[state.lang] || window.I18N.en;
    let s = dict[key] ?? window.I18N.en[key] ?? key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
    return s;
  }
  function applyI18n() {
    document.documentElement.lang = state.lang;
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    $$('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
    $$('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); el.setAttribute('aria-label', el.title); });
    $('#authLang').textContent = state.lang === 'ko' ? 'English' : '한국어';
  }
  function setLang(lang) {
    state.lang = lang === 'ko' ? 'ko' : 'en';
    LS.set('lang', state.lang);
    applyI18n();
    if (!$('#auth').classList.contains('hidden')) renderAuth();
    renderAll();
  }
  function errText(e) {
    if (!e) return '';
    const key = 'err.' + (e.code || '');
    const msg = t(key, { seconds: e.data?.retryAfter, detail: e.message });
    if (msg !== key) return msg;
    return e.message || t('err.generic');
  }

  // ---------- API ----------
  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mot' },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      const err = new Error(t('err.network'));
      err.code = 'network';
      throw err;
    }
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) {
      const err = new Error(data?.message || res.statusText);
      err.status = res.status;
      err.code = data?.error;
      err.data = data || {};
      if (res.status === 401 && err.code === 'unauthorized') showAuth('login');
      throw err;
    }
    return data;
  }

  // ---------- UI helpers ----------
  let toastTimer;
  function toast(msg, kind = '') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show ' + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3200);
  }
  function setMsg(el, msg, kind = '') {
    el.textContent = msg || '';
    el.className = el.className.replace(/\b(ok|bad)\b/g, '').trim() + (kind ? ' ' + kind : '');
  }
  function busy(btn, on) {
    btn.disabled = on;
    btn.classList.toggle('loading', on);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.className = 'offscreen';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(t('common.copied'), 'ok');
  }
  function el(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }

  // ---------- random ----------
  function randInt(n) {
    const a = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / n) * n;
    do crypto.getRandomValues(a); while (a[0] >= limit);
    return a[0] % n;
  }
  function randFrom(chars, len) {
    let s = '';
    for (let i = 0; i < len; i++) s += chars[randInt(chars.length)];
    return s;
  }
  const ADJ = ['amber', 'brave', 'calm', 'clever', 'cosmic', 'crisp', 'dusty', 'eager', 'fancy', 'gentle', 'golden', 'happy', 'hidden', 'icy', 'jolly', 'keen', 'lucky', 'mellow', 'misty', 'noble', 'quiet', 'rapid', 'rusty', 'silent', 'sunny', 'swift', 'tidy', 'vivid', 'witty', 'zesty'];
  const NOUN = ['acorn', 'badger', 'beacon', 'cactus', 'comet', 'falcon', 'fern', 'harbor', 'island', 'koala', 'lantern', 'maple', 'meadow', 'otter', 'panda', 'pebble', 'pine', 'quartz', 'raven', 'river', 'robin', 'shell', 'spark', 'tiger', 'tulip', 'violet', 'walrus', 'willow', 'yak', 'zebra'];
  function randomLocal() {
    const p = state.settings?.prefs || {};
    const len = Math.min(32, Math.max(4, Number(p.randomLength) || 10));
    switch (p.randomStyle) {
      case 'words':
        return `${ADJ[randInt(ADJ.length)]}.${NOUN[randInt(NOUN.length)]}${randInt(90) + 10}`;
      case 'letters':
        return randFrom('abcdefghijklmnopqrstuvwxyz', len);
      default:
        return randFrom('abcdefghijklmnopqrstuvwxyz', 1) + randFrom('abcdefghijklmnopqrstuvwxyz0123456789', len - 1);
    }
  }
  function randomPassword() {
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#%^*-_=+'];
    const all = sets.join('');
    const chars = sets.map((s) => s[randInt(s.length)]);
    while (chars.length < 20) chars.push(all[randInt(all.length)]);
    for (let i = chars.length - 1; i > 0; i--) { const j = randInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
    return chars.join('');
  }

  // ---------- Auth ----------
  let authNeedToken = false;
  function showAuth(mode, needToken) {
    state.authMode = mode;
    if (needToken !== undefined) authNeedToken = needToken;
    $('#main').classList.add('hidden');
    closeModal($('#settingsModal'));
    closeModal($('#delModal'));
    $('#auth').classList.remove('hidden');
    renderAuth();
    $('#authPw').value = '';
    $('#authPw2').value = '';
    setTimeout(() => (authNeedToken && mode === 'setup' ? $('#authToken') : $('#authPw')).focus(), 50);
  }
  function renderAuth() {
    const setup = state.authMode === 'setup';
    $('#authDesc').textContent = setup ? t('auth.setupDesc') : t('auth.loginDesc');
    $('#authBtn').textContent = setup ? t('auth.setupBtn') : t('auth.loginBtn');
    $('#authPw2Field').classList.toggle('hidden', !setup);
    $('#authTokenField').classList.toggle('hidden', !(setup && authNeedToken));
    $('#authPw').autocomplete = setup ? 'new-password' : 'current-password';
    $('#authErr').textContent = '';
  }
  $('#authLang').addEventListener('click', () => setLang(state.lang === 'ko' ? 'en' : 'ko'));
  $('#authForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pw = $('#authPw').value;
    const err = $('#authErr');
    err.textContent = '';
    if (pw.length < 8) { err.textContent = t('err.weak_password'); return; }
    const btn = $('#authBtn');
    busy(btn, true);
    try {
      if (state.authMode === 'setup') {
        if (pw !== $('#authPw2').value) { err.textContent = t('err.mismatch'); return; }
        await api('POST', '/api/setup', { password: pw, token: $('#authToken').value, lang: state.lang });
      } else {
        await api('POST', '/api/login', { password: pw });
      }
      $('#authPw').value = '';
      $('#authPw2').value = '';
      $('#authToken').value = '';
      await enterApp();
    } catch (e) {
      err.textContent = errText(e);
    } finally {
      busy(btn, false);
    }
  });

  // ---------- Boot ----------
  async function boot() {
    applyI18n();
    try {
      const s = await api('GET', '/api/status');
      if (s.lang && s.lang !== state.lang) { state.lang = s.lang; LS.set('lang', s.lang); applyI18n(); }
      if (!s.setup) showAuth('setup', s.needToken);
      else if (!s.authed) showAuth('login');
      else await enterApp();
    } catch (e) {
      document.body.prepend(el('div', { class: 'fatal' }, errText(e)));
    }
  }

  async function enterApp() {
    $('#auth').classList.add('hidden');
    $('#main').classList.remove('hidden');
    state.settings = await api('GET', '/api/settings');
    if (state.settings.prefs.lang && state.settings.prefs.lang !== state.lang) setLang(state.settings.prefs.lang);
    state.method = state.settings.prefs.defaultPasswordMethod || 'password';
    state.mode = state.settings.prefs.defaultInboxMode === 'alias' ? 'alias' : 'mailbox';
    if (!$('#mbPassword').value) $('#mbPassword').value = randomPassword();
    if (!$('#localPart').value) newRandomLocal();
    renderAll();
    if (!state.settings.configured) {
      openSettings();
    } else if (state.settings.prefs.autoSync !== false) {
      await doSync();
    }
  }

  // ---------- Sync ----------
  async function doSync({ quiet = false } = {}) {
    if (state.syncing) return;
    if (!state.settings?.configured) { renderAll(); return; }
    state.syncing = true;
    renderSyncLine();
    try {
      state.sync = await api('GET', '/api/sync');
      state.syncError = null;
      if (!quiet) {
        const bad = state.sync.domains.filter((d) => d.error).length;
        if (bad) toast(t('sync.partial', { n: bad }), 'bad');
      }
    } catch (e) {
      state.syncError = e;
      toast(errText(e), 'bad');
    } finally {
      state.syncing = false;
      renderAll();
    }
  }
  function applySync(sync) {
    if (sync) { state.sync = sync; state.syncError = null; }
  }
  $('#syncBtn').addEventListener('click', () => doSync());

  function renderSyncLine() {
    const line = $('#syncLine');
    $('#syncBtn').classList.toggle('spinning', state.syncing);
    if (state.syncing) { line.textContent = t('sync.syncing'); line.className = 'sync-line'; return; }
    if (state.syncError) { line.textContent = t('sync.failed') + ' · ' + errText(state.syncError); line.className = 'sync-line bad'; return; }
    if (state.sync) {
      const time = new Date(state.sync.syncedAt).toLocaleTimeString(state.lang === 'ko' ? 'ko-KR' : 'en-US');
      line.textContent = t('sync.last', { time });
      line.className = 'sync-line';
      return;
    }
    line.textContent = state.settings?.configured ? t('sync.never') : '';
    line.className = 'sync-line';
  }

  // ---------- Rendering ----------
  function domains() {
    return state.sync ? state.sync.domains : [];
  }
  function renderAll() {
    if (!state.settings) return;
    renderSyncLine();
    renderCreate();
    renderManage();
    renderSettings();
    $('#versionLine').textContent = `Migadu OneTouch v${state.settings.version}`;
  }

  function renderCreate() {
    const configured = state.settings.configured;
    $('#notConfigured').hidden = configured;
    const sel = $('#domainSel');
    const list = domains().filter((d) => !d.error).map((d) => d.domain);
    const cur = sel.value || LS.get('domain', '');
    sel.replaceChildren(...(list.length ? list.map((d) => el('option', { value: d }, d)) : [el('option', { value: '' }, state.syncing ? t('sync.syncing') : t('create.noDomain'))]));
    if (list.includes(cur)) sel.value = cur;
    sel.disabled = !list.length;
    const alias = state.mode === 'alias';
    $$('#modeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
    $('#modeHelp').textContent = t(alias ? 'create.modeAliasHelp' : 'create.modeMailboxHelp');
    $('#mailboxFields').classList.toggle('hidden', alias);
    $('#destField').classList.toggle('hidden', !alias);
    $$('#methodSeg button').forEach((b) => b.classList.toggle('active', b.dataset.method === state.method));
    $('#pwField').classList.toggle('hidden', state.method !== 'password');
    $('#inviteField').classList.toggle('hidden', state.method !== 'invitation');
    const hasDest = renderDest();
    $('#createBtn').textContent = t(alias ? 'create.submitAlias' : 'create.submit');
    $('#createBtn').disabled = !configured || !list.length || state.syncing || (alias && !hasDest);
    updatePreview();
  }
  // Destination inboxes for routing mode: mailboxes on the selected domain only (Migadu limitation).
  function renderDest() {
    const sel = $('#destSel');
    const domain = $('#domainSel').value;
    const d = domains().find((x) => x.domain === domain && !x.error);
    const list = d ? d.mailboxes.map((m) => m.address) : [];
    // Keep the current pick; otherwise preselect the inbox last used for this domain (stored on the server).
    const cur = sel.value && list.includes(sel.value) ? sel.value : state.settings.lastDestinations?.[domain] || '';
    sel.replaceChildren(...(list.length ? list.map((a) => el('option', { value: a }, a)) : [el('option', { value: '' }, t('create.noDest'))]));
    if (list.includes(cur)) sel.value = cur;
    sel.disabled = !list.length;
    $('#destHelp').textContent = t('create.destHelp');
    return list.length > 0;
  }
  function updatePreview() {
    const local = $('#localPart').value.trim().toLowerCase();
    const domain = $('#domainSel').value;
    $('#addrPreview').textContent = local && domain ? `${local}@${domain}` : '';
  }

  function renderManage() {
    const all = domains();
    const total = all.reduce((n, d) => n + d.mailboxes.length + d.aliases.length, 0);
    $('#countBadge').textContent = String(total);

    const filterSel = $('#domainFilter');
    const curFilter = filterSel.value;
    filterSel.replaceChildren(
      el('option', { value: '' }, t('manage.allDomains')),
      ...all.map((d) => el('option', { value: d.domain }, `${d.domain} (${d.mailboxes.length + d.aliases.length})`)),
    );
    if (all.some((d) => d.domain === curFilter)) filterSel.value = curFilter;

    const q = $('#searchInput').value.trim().toLowerCase();
    const listEl = $('#mbList');
    if (!state.settings.configured) {
      listEl.replaceChildren(el('div', { class: 'empty' }, t('setup.needApi')));
      return;
    }
    if (!state.sync) {
      listEl.replaceChildren(el('div', { class: 'empty' }, state.syncing ? t('sync.syncing') : t('sync.never')));
      return;
    }
    if (!all.length) {
      listEl.replaceChildren(el('div', { class: 'empty' }, t('manage.noDomains'), state.sync.autoError ? el('small', { class: 'muted block' }, state.sync.autoError.message) : null));
      return;
    }
    const groups = [];
    for (const d of all) {
      if (filterSel.value && d.domain !== filterSel.value) continue;
      const items = d.mailboxes.filter((m) => !q || m.address.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
      const aliasItems = d.aliases.filter((a) => !q || a.address.toLowerCase().includes(q) || a.destinations.some((x) => x.toLowerCase().includes(q)));
      const count = d.mailboxes.length + d.aliases.length;
      const shown = items.length + aliasItems.length;
      if (q && !shown && !d.error && !d.aliasError) continue;
      groups.push(
        el('div', { class: 'group' },
          el('div', { class: 'group-head' },
            el('span', { class: 'group-name' }, d.domain),
            d.manual ? el('span', { class: 'tag' }, t('manage.manualTag')) : null,
            el('span', { class: 'group-count' }, q ? `${shown} / ${count}` : String(count)),
          ),
          d.error
            ? el('div', { class: 'group-err' }, t('manage.domainError'), ' ', el('small', {}, d.error.message))
            : shown
              ? el('ul', { class: 'mb-items' }, items.map(renderMailbox), aliasItems.map(renderAlias))
              : el('div', { class: 'group-empty' }, t('manage.empty')),
          d.aliasError ? el('div', { class: 'group-err' }, t('manage.aliasError'), ' ', el('small', {}, d.aliasError.message)) : null,
        ),
      );
    }
    listEl.replaceChildren(...(groups.length ? groups : [el('div', { class: 'empty' }, t('manage.noResults'))]));
  }

  function renderMailbox(m) {
    return el('li', { class: 'mb' },
      el('div', { class: 'mb-main' },
        el('div', { class: 'mb-addr' }, m.localPart, el('span', { class: 'mb-dom' }, '@' + m.domain)),
        m.name && m.name !== m.localPart ? el('div', { class: 'mb-name' }, m.name) : null,
      ),
      el('button', { class: 'icon-btn soft sm', type: 'button', title: t('common.copy'), 'aria-label': t('common.copy'), onclick: () => copy(m.address) }, '⧉'),
      el('button', { class: 'btn danger-soft sm', type: 'button', onclick: () => openDelete(m, 'mailbox') }, t('manage.delete')),
    );
  }
  function renderAlias(a) {
    return el('li', { class: 'mb' },
      el('div', { class: 'mb-main' },
        el('div', { class: 'mb-addr' }, a.localPart, el('span', { class: 'mb-dom' }, '@' + a.domain)),
        el('div', { class: 'mb-name' }, el('span', { class: 'tag route' }, t('manage.alias')), ' → ' + a.destinations.join(', ')),
      ),
      el('button', { class: 'icon-btn soft sm', type: 'button', title: t('common.copy'), 'aria-label': t('common.copy'), onclick: () => copy(a.address) }, '⧉'),
      el('button', { class: 'btn danger-soft sm', type: 'button', onclick: () => openDelete(a, 'alias') }, t('manage.delete')),
    );
  }

  // ---------- Create ----------
  function newRandomLocal() {
    state.lastRandom = randomLocal();
    $('#localPart').value = state.lastRandom;
    updatePreview();
  }
  $('#randomBtn').addEventListener('click', newRandomLocal);
  $('#genPwBtn').addEventListener('click', () => { $('#mbPassword').value = randomPassword(); });
  $('#localPart').addEventListener('input', updatePreview);
  $('#domainSel').addEventListener('change', () => { LS.set('domain', $('#domainSel').value); $('#destSel').value = ''; renderCreate(); });
  $$('#modeSeg button').forEach((b) => b.addEventListener('click', () => { state.mode = b.dataset.mode; $('#createErr').textContent = ''; renderCreate(); }));
  $$('#methodSeg button').forEach((b) => b.addEventListener('click', () => { state.method = b.dataset.method; renderCreate(); }));

  $('#createForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errEl = $('#createErr');
    errEl.textContent = '';
    const localPart = $('#localPart').value.trim().toLowerCase();
    const domain = $('#domainSel').value;
    const name = $('#displayName').value.trim();
    const password = $('#mbPassword').value;
    const invitationEmail = $('#inviteEmail').value.trim();
    if (!/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(localPart) || localPart.includes('..')) { errEl.textContent = t('err.invalid_local'); return; }
    if (!domain) { errEl.textContent = t('create.noDomain'); return; }
    if (state.mode === 'alias') { await createAlias(localPart, domain); return; }
    if (state.method === 'password' && password.length < 8) { errEl.textContent = t('err.weak_mailbox_password'); return; }
    if (state.method === 'invitation' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(invitationEmail)) { errEl.textContent = t('err.invalid_email'); return; }

    const btn = $('#createBtn');
    busy(btn, true);
    state.syncing = true;
    renderSyncLine();
    try {
      const r = await api('POST', '/api/mailboxes', { domain, localPart, name, passwordMethod: state.method, password, invitationEmail });
      applySync(r.sync);
      showResult(r.created.address, state.method === 'password' ? password : null, invitationEmail);
      toast(t('create.toast', { addr: r.created.address }), 'ok');
      $('#displayName').value = '';
      $('#mbPassword').value = randomPassword();
      newRandomLocal();
    } catch (e) {
      applySync(e.data?.sync);
      errEl.textContent = errText(e);
    } finally {
      state.syncing = false;
      busy(btn, false);
      renderAll();
    }
  });

  async function createAlias(localPart, domain) {
    const errEl = $('#createErr');
    const destination = $('#destSel').value;
    if (!destination) { errEl.textContent = t('err.invalid_destination'); return; }
    const btn = $('#createBtn');
    busy(btn, true);
    state.syncing = true;
    renderSyncLine();
    try {
      const r = await api('POST', '/api/aliases', { domain, localPart, destination });
      applySync(r.sync);
      state.settings.lastDestinations = { ...state.settings.lastDestinations, [domain]: r.created.destinations[0] || destination };
      showResult(r.created.address, null, null, r.created.destinations.join(', '));
      toast(t('create.toast', { addr: r.created.address }), 'ok');
      newRandomLocal();
    } catch (e) {
      applySync(e.data?.sync);
      errEl.textContent = errText(e);
    } finally {
      state.syncing = false;
      busy(btn, false);
      renderAll();
    }
  }

  function showResult(address, password, inviteEmail, dest) {
    const box = $('#createResult');
    $('#resAddr').textContent = address;
    $('#resDest').textContent = dest || '';
    $('#resDestRow').classList.toggle('hidden', !dest);
    $('#resPw').textContent = password || '';
    $('#resPwRow').classList.toggle('hidden', !password);
    $('#copyAllBtn').classList.toggle('hidden', !password);
    $('#resNote').textContent = dest ? t('create.aliasNote', { dest }) : password ? t('create.pwNote') : t('create.inviteNote', { email: inviteEmail });
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  $$('[data-copy]').forEach((b) => b.addEventListener('click', () => copy($('#' + b.dataset.copy).textContent)));
  $('#copyAllBtn').addEventListener('click', () => copy(`${$('#resAddr').textContent}\n${$('#resPw').textContent}`));

  // ---------- Manage / delete ----------
  $('#searchInput').addEventListener('input', renderManage);
  $('#domainFilter').addEventListener('change', renderManage);

  const del = { mb: null, kind: 'mailbox', step: 1, timer: null };
  function openDelete(mb, kind) {
    del.mb = mb;
    del.kind = kind;
    del.step = 1;
    $('#delErr').textContent = '';
    renderDelete();
    openModal($('#delModal'));
  }
  function renderDelete() {
    clearInterval(del.timer);
    const next = $('#delNext');
    $('#delAddr').textContent = del.mb.address;
    $('#delStep1').classList.toggle('active', del.step >= 1);
    $('#delStep2').classList.toggle('active', del.step >= 2);
    $('#delModal .modal-card').classList.toggle('step2', del.step === 2);
    if (del.kind === 'alias') {
      // Removing an alias loses no mail, so a single confirmation is enough.
      $('#delStep2').classList.add('active');
      $('#delTitle').textContent = t('del.titleAlias');
      $('#delText').textContent = t('del.textAlias');
      next.textContent = t('del.confirm');
      next.disabled = false;
    } else if (del.step === 1) {
      $('#delTitle').textContent = t('del.title1');
      $('#delText').textContent = t('del.text1');
      next.textContent = t('del.continue');
      next.disabled = false;
    } else {
      $('#delTitle').textContent = t('del.title2');
      $('#delText').textContent = t('del.text2');
      let left = 3;
      next.disabled = true;
      next.textContent = `${t('del.confirm')} (${left})`;
      del.timer = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(del.timer);
          next.disabled = false;
          next.textContent = t('del.confirm');
        } else {
          next.textContent = `${t('del.confirm')} (${left})`;
        }
      }, 1000);
    }
  }
  $('#delNext').addEventListener('click', async () => {
    if (del.kind === 'mailbox' && del.step === 1) { del.step = 2; renderDelete(); return; }
    const btn = $('#delNext');
    busy(btn, true);
    state.syncing = true;
    renderSyncLine();
    try {
      const m = del.mb;
      const base = del.kind === 'alias' ? '/api/aliases' : '/api/mailboxes';
      const r = await api('DELETE', `${base}/${encodeURIComponent(m.domain)}/${encodeURIComponent(m.localPart)}`);
      applySync(r.sync);
      closeModal($('#delModal'));
      toast(t('del.toast', { addr: r.deleted }), 'ok');
    } catch (e) {
      applySync(e.data?.sync);
      $('#delErr').textContent = errText(e);
    } finally {
      state.syncing = false;
      busy(btn, false);
      renderAll();
    }
  });

  // ---------- Modals ----------
  function openModal(m) {
    m.classList.remove('hidden');
    requestAnimationFrame(() => m.classList.add('open'));
    document.body.classList.add('modal-open');
  }
  function closeModal(m) {
    if (m.classList.contains('hidden')) return;
    m.classList.remove('open');
    if (m.id === 'delModal') clearInterval(del.timer);
    setTimeout(() => {
      m.classList.add('hidden');
      if (!$$('.modal:not(.hidden)').length) document.body.classList.remove('modal-open');
    }, 180);
  }
  $$('.modal').forEach((m) => $$('[data-close]', m).forEach((c) => c.addEventListener('click', () => closeModal(m))));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $$('.modal.open').forEach(closeModal);
  });

  // ---------- Settings ----------
  function openSettings() {
    fillSettings();
    openModal($('#settingsModal'));
  }
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#openSettingsCta').addEventListener('click', openSettings);

  function fillSettings() {
    const s = state.settings;
    $('#setEmail').value = s.adminEmail;
    $('#setKey').value = '';
    $('#setKey').placeholder = s.apiKeySet ? t('settings.keySaved', { hint: s.apiKeyHint }) : t('settings.keyPh');
    $('#keyHint').textContent = s.apiKeySet ? t('settings.keyKeep') : '';
    $('#setEndpoint').value = s.endpoint;
    $('#setEndpoint').placeholder = s.defaultEndpoint;
    $('#setStyle').value = s.prefs.randomStyle;
    $('#setLength').value = s.prefs.randomLength;
    $('#setMethod').value = s.prefs.defaultPasswordMethod;
    $('#setMode').value = s.prefs.defaultInboxMode || 'mailbox';
    $('#setLang').value = state.lang;
    $('#setSession').value = s.prefs.sessionHours;
    $('#setAutoSync').checked = s.prefs.autoSync !== false;
    ['#connMsg', '#pwMsg', '#resetMsg', '#domainMsg'].forEach((id) => setMsg($(id), ''));
    renderSettings();
  }

  function renderSettings() {
    const s = state.settings;
    if (!s) return;
    const auto = domains().filter((d) => !d.manual).map((d) => d.domain);
    const autoBox = $('#autoDomains');
    if (state.sync?.autoError) {
      autoBox.replaceChildren(el('span', { class: 'muted small' }, t('settings.autoFailed', { detail: state.sync.autoError.message })));
    } else {
      autoBox.replaceChildren(...(auto.length ? auto.map((d) => el('span', { class: 'chip' }, d, el('small', {}, ' · ' + t('settings.auto')))) : [el('span', { class: 'muted small' }, t('settings.noAuto'))]));
    }
    $('#manualDomains').replaceChildren(...s.manualDomains.map((d) => el('span', { class: 'chip manual' }, d,
      el('button', { type: 'button', class: 'chip-x', 'aria-label': t('settings.removeDomain'), title: t('settings.removeDomain'), onclick: () => saveManualDomains(s.manualDomains.filter((x) => x !== d)) }, '✕'))));
  }

  async function saveSettings(patch) {
    state.settings = await api('PUT', '/api/settings', patch);
    return state.settings;
  }

  function connFormValues() {
    const body = { adminEmail: $('#setEmail').value.trim(), endpoint: $('#setEndpoint').value.trim() };
    const key = $('#setKey').value.trim();
    if (key) body.apiKey = key;
    return body;
  }

  $('#connForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('#connMsg');
    const btn = ev.submitter || $('#connForm button[type=submit]');
    busy(btn, true);
    try {
      await saveSettings(connFormValues());
      fillSettings();
      setMsg(msg, t('settings.saved'), 'ok');
      await doSync();
    } catch (e) {
      setMsg(msg, errText(e), 'bad');
    } finally {
      busy(btn, false);
    }
  });

  $('#testConnBtn').addEventListener('click', async () => {
    const msg = $('#connMsg');
    const btn = $('#testConnBtn');
    busy(btn, true);
    setMsg(msg, t('settings.testing'));
    try {
      const r = await api('POST', '/api/settings/test', connFormValues());
      if (r.ok) setMsg(msg, t('settings.testOk', { n: r.domains.length, list: r.domains.join(', ') }), 'ok');
      else setMsg(msg, t('settings.testFail', { status: r.error.status || '-', detail: r.error.message }), 'bad');
    } catch (e) {
      setMsg(msg, errText(e), 'bad');
    } finally {
      busy(btn, false);
    }
  });

  async function saveManualDomains(list) {
    const msg = $('#domainMsg');
    try {
      await saveSettings({ manualDomains: list });
      setMsg(msg, '');
      renderSettings();
      await doSync({ quiet: true });
    } catch (e) {
      setMsg(msg, errText(e), 'bad');
    }
  }
  $('#addDomainForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const input = $('#newDomain');
    const d = input.value.trim().toLowerCase().replace(/^@/, '');
    if (!d) return;
    if (state.settings.manualDomains.includes(d)) { input.value = ''; return; }
    input.value = '';
    await saveManualDomains([...state.settings.manualDomains, d]);
  });

  async function savePref(key, value) {
    try {
      await saveSettings({ prefs: { [key]: value } });
      toast(t('settings.saved'), 'ok');
    } catch (e) {
      toast(errText(e), 'bad');
    }
  }
  $('#setStyle').addEventListener('change', async (e) => { await savePref('randomStyle', e.target.value); newRandomLocal(); });
  $('#setLength').addEventListener('change', async (e) => { await savePref('randomLength', Number(e.target.value)); $('#setLength').value = state.settings.prefs.randomLength; newRandomLocal(); });
  $('#setMethod').addEventListener('change', (e) => { savePref('defaultPasswordMethod', e.target.value); state.method = e.target.value; renderCreate(); });
  $('#setMode').addEventListener('change', (e) => { savePref('defaultInboxMode', e.target.value); state.mode = e.target.value; renderCreate(); });
  $('#setSession').addEventListener('change', async (e) => { await savePref('sessionHours', Number(e.target.value)); $('#setSession').value = state.settings.prefs.sessionHours; });
  $('#setAutoSync').addEventListener('change', (e) => savePref('autoSync', e.target.checked));
  $('#setLang').addEventListener('change', (e) => { setLang(e.target.value); savePref('lang', e.target.value); fillSettings(); });

  $('#pwForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('#pwMsg');
    const current = $('#pwCurrent').value;
    const next = $('#pwNew').value;
    if (next.length < 8) { setMsg(msg, t('err.weak_password'), 'bad'); return; }
    if (next !== $('#pwNew2').value) { setMsg(msg, t('err.mismatch'), 'bad'); return; }
    const btn = ev.submitter || $('#pwForm button[type=submit]');
    busy(btn, true);
    try {
      await api('POST', '/api/settings/password', { current, next });
      $('#pwCurrent').value = $('#pwNew').value = $('#pwNew2').value = '';
      setMsg(msg, t('settings.pwChanged'), 'ok');
    } catch (e) {
      setMsg(msg, errText(e), 'bad');
    } finally {
      busy(btn, false);
    }
  });

  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('POST', '/api/logout'); } catch { /* ignore */ }
    state.sync = null;
    showAuth('login');
  });

  $('#resetForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const msg = $('#resetMsg');
    if (!confirm(t('settings.resetConfirm'))) return;
    try {
      await api('POST', '/api/settings/reset', { password: $('#resetPw').value });
      $('#resetPw').value = '';
      state.sync = null;
      state.settings = null;
      showAuth('setup', false);
      boot();
    } catch (e) {
      setMsg(msg, errText(e), 'bad');
    }
  });

  // ---------- Pager (tabs + swipe) ----------
  const viewport = $('#viewport');
  const track = $('#track');
  function goPage(i, animate = true) {
    state.page = Math.max(0, Math.min(1, i));
    track.classList.toggle('anim', animate);
    track.style.transform = `translateX(${-state.page * 50}%)`;
    $$('.tab').forEach((tab) => {
      const on = Number(tab.dataset.page) === state.page;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', String(on));
    });
    $('#tabInd').style.transform = `translateX(${state.page * 100}%)`;
    $$('.page').forEach((p, idx) => p.setAttribute('aria-hidden', String(idx !== state.page)));
    $$('.page').forEach((p, idx) => { p.inert = idx !== state.page; });
  }
  $$('.tab').forEach((tab) => tab.addEventListener('click', () => goPage(Number(tab.dataset.page))));

  let drag = null;
  viewport.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const tgt = e.target;
    if (tgt.closest('input, select, textarea')) return;
    drag = { x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, locked: null, w: viewport.clientWidth };
  }, { passive: true });
  viewport.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const dx = e.touches[0].clientX - drag.x;
    const dy = e.touches[0].clientY - drag.y;
    if (drag.locked === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) drag.locked = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
    if (drag.locked !== 'x') return;
    e.preventDefault();
    drag.dx = dx;
    let off = -state.page * drag.w + dx;
    off = Math.min(0, Math.max(-drag.w, off));
    track.classList.remove('anim');
    track.style.transform = `translateX(${off}px)`;
  }, { passive: false });
  const endDrag = () => {
    if (!drag) return;
    if (drag.locked === 'x') {
      const th = Math.min(80, drag.w * 0.2);
      if (drag.dx < -th) goPage(state.page + 1);
      else if (drag.dx > th) goPage(state.page - 1);
      else goPage(state.page);
    }
    drag = null;
  };
  viewport.addEventListener('touchend', endDrag);
  viewport.addEventListener('touchcancel', endDrag);
  document.addEventListener('keydown', (e) => {
    if ($$('.modal.open').length || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowRight') goPage(state.page + 1);
    if (e.key === 'ArrowLeft') goPage(state.page - 1);
  });

  // Re-sync when the app returns to the foreground after a while (mobile tab switching).
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000 && state.settings?.configured && state.settings.prefs.autoSync !== false && !$('#main').classList.contains('hidden')) doSync({ quiet: true });
  });

  goPage(0, false);
  boot();
})();
