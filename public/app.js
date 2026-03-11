function $(id) {
  return document.getElementById(id);
}

const STORAGE = {
  lastForm: 'db-query-editor.connection',
  connections: 'dbqe.connections',
  savedQueries: 'dbqe.savedQueries',
  history: 'dbqe.history',
  activeConnId: 'dbqe.activeConnId',
  activeQueryId: 'dbqe.activeQueryId',
};

function nowIso() {
  return new Date().toISOString();
}

function uid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id_${Math.random().toString(16).slice(2)}_${Date.now()}`;
}

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function safeJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function readList(key, fallback) {
  const raw = localStorage.getItem(key);
  const val = raw ? safeJsonParse(raw) : null;
  return Array.isArray(val) ? val : fallback;
}

function writeList(key, val) {
  localStorage.setItem(key, JSON.stringify(val));
}

let activeConnId = null;
let activeQueryId = null;
let connections = [];
let savedQueries = [];
let history = [];

function loadRemembered() {
  const raw = localStorage.getItem(STORAGE.lastForm);
  const data = raw ? safeJsonParse(raw) : null;
  if (!data) return;
  // URL can contain a password; intentionally never persisted.
  $('dbUrl').value = '';
  $('host').value = data.host || '';
  $('port').value = data.port || 5432;
  $('database').value = data.database || '';
  $('user').value = data.user || '';
  // Password is intentionally not persisted.
  $('password').value = '';
  $('sslEnabled').checked = Boolean(data.sslEnabled);
  $('sslRejectUnauthorized').checked = Boolean(data.sslRejectUnauthorized);
  $('caPem').value = data.caPem || '';
  $('remember').checked = true;
}

function maybeRemember(connection) {
  if (!$('remember').checked) {
    localStorage.removeItem(STORAGE.lastForm);
    return;
  }
  localStorage.setItem(STORAGE.lastForm, JSON.stringify(connection));
}

function getConnection() {
  // URL can embed password; we use it for runtime connections but never persist it.
  const url = $('dbUrl').value.trim();
  const connection = {
    url: url || undefined,
    host: $('host').value.trim(),
    port: Number($('port').value || 5432),
    database: $('database').value.trim(),
    user: $('user').value.trim(),
    password: $('password').value,
    ssl: {
      enabled: $('sslEnabled').checked,
      rejectUnauthorized: $('sslRejectUnauthorized').checked,
      caPem: $('caPem').value,
    },
  };
  maybeRemember({
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    sslEnabled: connection.ssl.enabled,
    sslRejectUnauthorized: connection.ssl.rejectUnauthorized,
    caPem: connection.ssl.caPem,
  });
  return connection;
}

function connectionLabel() {
  const active = connections.find((c) => c.id === activeConnId);
  if (active && active.name) return active.name;

  const host = $('host').value.trim();
  const db = $('database').value.trim();
  if (host && db) return `${host} / ${db}`;
  return host || db || 'Unknown connection';
}

function computeConnSummary() {
  const active = connections.find((c) => c.id === activeConnId);
  if (active) {
    return `${active.name || '(unnamed)'} • ${active.host}:${active.port} / ${active.database}`;
  }

  const host = $('host').value.trim();
  const port = $('port').value ? Number($('port').value) : 5432;
  const db = $('database').value.trim();
  const user = $('user').value.trim();
  const parts = [];
  if (host) parts.push(`${host}:${port}`);
  if (db) parts.push(db);
  if (user) parts.push(`as ${user}`);
  return parts.length ? parts.join(' / ') : 'Not configured';
}

function updateConnUi() {
  const badge = $('activeConn');
  if (badge) badge.textContent = computeConnSummary();
  const summary = $('connSummary');
  if (summary) summary.textContent = computeConnSummary();
}

function clearResults() {
  $('meta').textContent = '';
  $('error').hidden = true;
  $('error').textContent = '';
  $('table').querySelector('thead').innerHTML = '';
  $('table').querySelector('tbody').innerHTML = '';
}

function renderTable(columns, rows) {
  const thead = $('table').querySelector('thead');
  const tbody = $('table').querySelector('tbody');

  thead.innerHTML = '';
  tbody.innerHTML = '';

  if (!columns || columns.length === 0) return;

  const trh = document.createElement('tr');
  columns.forEach((c) => {
    const th = document.createElement('th');
    th.textContent = c;
    trh.appendChild(th);
  });
  thead.appendChild(trh);

  rows.forEach((row) => {
    const tr = document.createElement('tr');
    columns.forEach((c) => {
      const td = document.createElement('td');
      const v = row[c];
      td.textContent = v === null || v === undefined ? '' : String(v);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

function renderConnections() {
  const wrap = $('connList');
  wrap.innerHTML = '';
  if (connections.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.textContent = 'No saved connection profiles yet.';
    wrap.appendChild(empty);
    return;
  }

  connections
    .slice()
    .sort((a, b) => (b.lastUsedAt || '').localeCompare(a.lastUsedAt || ''))
    .forEach((c) => {
      const item = document.createElement('div');
      item.className = 'item';

      const top = document.createElement('div');
      top.className = 'itemTop';

      const left = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'itemTitle';
      title.textContent = c.name || '(unnamed)';
      const sub = document.createElement('div');
      sub.className = 'itemSub';
      sub.textContent = `${c.host}:${c.port} / ${c.database} as ${c.user}`;
      left.appendChild(title);
      left.appendChild(sub);

      const right = document.createElement('div');
      right.className = 'pill';
      if (c.id === activeConnId) {
        right.textContent = 'Active';
      } else if (c.lastUsedAt) {
        right.textContent = new Date(c.lastUsedAt).toLocaleString();
      } else {
        right.textContent = '';
      }

      top.appendChild(left);
      top.appendChild(right);

      const btns = document.createElement('div');
      btns.className = 'itemBtns';

      const btnLoad = document.createElement('button');
      btnLoad.className = 'btn btn-mini btn-secondary';
      btnLoad.type = 'button';
      btnLoad.textContent = 'Load';
      btnLoad.addEventListener('click', () => {
        $('connName').value = c.name || '';
        $('dbUrl').value = '';
        $('host').value = c.host || '';
        $('port').value = c.port || 5432;
        $('database').value = c.database || '';
        $('user').value = c.user || '';
        $('password').value = '';
        $('sslEnabled').checked = Boolean(c.sslEnabled);
        $('sslRejectUnauthorized').checked = Boolean(c.sslRejectUnauthorized);
        $('caPem').value = c.caPem || '';
        activeConnId = c.id;
        localStorage.setItem(STORAGE.activeConnId, activeConnId);
        setStatus(`Loaded connection: ${c.name}`, '');
        renderConnections();
        updateConnUi();
      });

      const btnUse = document.createElement('button');
      btnUse.className = 'btn btn-mini btn-ghost';
      btnUse.type = 'button';
      btnUse.textContent = 'Set active';
      btnUse.addEventListener('click', () => {
        activeConnId = c.id;
        c.lastUsedAt = nowIso();
        localStorage.setItem(STORAGE.activeConnId, activeConnId);
        writeList(STORAGE.connections, connections);
        renderConnections();
        updateConnUi();
      });

      const btnDel = document.createElement('button');
      btnDel.className = 'btn btn-mini btn-ghost';
      btnDel.type = 'button';
      btnDel.textContent = 'Delete';
      btnDel.addEventListener('click', () => {
        const ok = confirm(`Delete connection profile "${c.name || '(unnamed)'}"?`);
        if (!ok) return;
        connections = connections.filter((x) => x.id !== c.id);
        if (activeConnId === c.id) {
          activeConnId = null;
          localStorage.removeItem(STORAGE.activeConnId);
        }
        writeList(STORAGE.connections, connections);
        renderConnections();
      });

      btns.appendChild(btnLoad);
      btns.appendChild(btnUse);
      btns.appendChild(btnDel);

      item.appendChild(top);
      item.appendChild(btns);
      wrap.appendChild(item);
    });
}

function renderSavedQueries() {
  const wrap = $('savedList');
  wrap.innerHTML = '';
  if (savedQueries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.textContent = 'No saved queries yet.';
    wrap.appendChild(empty);
    return;
  }

  savedQueries
    .slice()
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
    .forEach((q) => {
      const item = document.createElement('div');
      item.className = 'item';

      const top = document.createElement('div');
      top.className = 'itemTop';

      const left = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'itemTitle';
      title.textContent = q.name || '(unnamed)';
      const sub = document.createElement('div');
      sub.className = 'itemSub';
      const snippet = String(q.sql || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      sub.textContent = snippet || '(empty)';
      left.appendChild(title);
      left.appendChild(sub);

      const right = document.createElement('div');
      right.className = 'pill';
      if (q.id === activeQueryId) {
        right.textContent = 'Editing';
      } else if (q.lastRunAt) {
        right.textContent = `Last run: ${new Date(q.lastRunAt).toLocaleString()}`;
      } else {
        right.textContent = '';
      }

      top.appendChild(left);
      top.appendChild(right);

      const btns = document.createElement('div');
      btns.className = 'itemBtns';

      const btnLoad = document.createElement('button');
      btnLoad.className = 'btn btn-mini btn-secondary';
      btnLoad.type = 'button';
      btnLoad.textContent = 'Load';
      btnLoad.addEventListener('click', () => {
        $('queryName').value = q.name || '';
        $('sql').value = q.sql || '';
        activeQueryId = q.id;
        localStorage.setItem(STORAGE.activeQueryId, activeQueryId);
        setStatus(`Loaded query: ${q.name}`, '');
        renderSavedQueries();
      });

      const btnRun = document.createElement('button');
      btnRun.className = 'btn btn-mini btn-primary';
      btnRun.type = 'button';
      btnRun.textContent = 'Run';
      btnRun.addEventListener('click', async () => {
        $('queryName').value = q.name || '';
        $('sql').value = q.sql || '';
        activeQueryId = q.id;
        localStorage.setItem(STORAGE.activeQueryId, activeQueryId);
        renderSavedQueries();
        await run();
      });

      const btnDel = document.createElement('button');
      btnDel.className = 'btn btn-mini btn-ghost';
      btnDel.type = 'button';
      btnDel.textContent = 'Delete';
      btnDel.addEventListener('click', () => {
        const ok = confirm(`Delete saved query "${q.name || '(unnamed)'}"?`);
        if (!ok) return;
        savedQueries = savedQueries.filter((x) => x.id !== q.id);
        if (activeQueryId === q.id) {
          activeQueryId = null;
          localStorage.removeItem(STORAGE.activeQueryId);
          $('queryName').value = '';
        }
        writeList(STORAGE.savedQueries, savedQueries);
        renderSavedQueries();
      });

      btns.appendChild(btnLoad);
      btns.appendChild(btnRun);
      btns.appendChild(btnDel);

      item.appendChild(top);
      item.appendChild(btns);
      wrap.appendChild(item);
    });
}

function renderHistory() {
  const wrap = $('historyList');
  wrap.innerHTML = '';
  if (history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.textContent = 'No history yet.';
    wrap.appendChild(empty);
    return;
  }

  history.forEach((h) => {
    const item = document.createElement('div');
    item.className = 'item';

    const top = document.createElement('div');
    top.className = 'itemTop';

    const left = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'itemTitle';
    title.textContent = h.connection || 'Unknown connection';
    const sub = document.createElement('div');
    sub.className = 'itemSub';
    sub.textContent = String(h.sql || '').trim().replace(/\s+/g, ' ').slice(0, 140) || '(empty)';
    left.appendChild(title);
    left.appendChild(sub);

    const right = document.createElement('div');
    right.className = 'pill';
    const dot = document.createElement('span');
    dot.className = h.ok ? 'dotOk' : 'dotBad';
    const txt = document.createElement('span');
    const when = h.startedAt ? new Date(h.startedAt).toLocaleString() : '';
    const dur = typeof h.durationMs === 'number' ? `${h.durationMs}ms` : '';
    const rows = typeof h.rowCount === 'number' ? `${h.rowCount} rows` : '';
    txt.textContent = [when, dur, rows].filter(Boolean).join(' • ');
    right.appendChild(dot);
    right.appendChild(txt);

    top.appendChild(left);
    top.appendChild(right);

    const btns = document.createElement('div');
    btns.className = 'itemBtns';

    const btnLoad = document.createElement('button');
    btnLoad.className = 'btn btn-mini btn-secondary';
    btnLoad.type = 'button';
    btnLoad.textContent = 'Load';
    btnLoad.addEventListener('click', () => {
      $('sql').value = h.sql || '';
      setStatus('Loaded from history', '');
    });

    const btnRun = document.createElement('button');
    btnRun.className = 'btn btn-mini btn-primary';
    btnRun.type = 'button';
    btnRun.textContent = 'Run';
    btnRun.addEventListener('click', async () => {
      $('sql').value = h.sql || '';
      await run();
    });

    btns.appendChild(btnLoad);
    btns.appendChild(btnRun);

    item.appendChild(top);
    item.appendChild(btns);
    wrap.appendChild(item);
  });
}

function pushHistory(entry) {
  history.unshift(entry);
  if (history.length > 50) history = history.slice(0, 50);
  writeList(STORAGE.history, history);
  renderHistory();
}

async function ping() {
  setStatus('Testing connection...', '');
  clearResults();
  const data = await postJson('/api/ping', { connection: getConnection() });
  setStatus('Connection OK', 'ok');
  $('meta').textContent = `OK in ${data.durationMs}ms`;
}

async function run() {
  const sql = $('sql').value;
  if (!sql.trim()) {
    setStatus('SQL is required.', 'bad');
    return;
  }

  setStatus('Running query...', '');
  clearResults();

  try {
    const startedAt = nowIso();
    const data = await postJson('/api/query', { connection: getConnection(), sql });
    setStatus('Done', 'ok');
    $('meta').textContent = `${data.command || 'OK'} • ${data.rowCount ?? 0} rows • ${data.durationMs}ms`;
    renderTable(data.columns, data.rows);

    // Mark saved query last run if it matches the current editor state.
    if (activeQueryId) {
      const q = savedQueries.find((x) => x.id === activeQueryId);
      if (q) {
        q.lastRunAt = nowIso();
        q.updatedAt = nowIso();
        writeList(STORAGE.savedQueries, savedQueries);
        renderSavedQueries();
      }
    }

    // Mark active connection last used.
    if (activeConnId) {
      const c = connections.find((x) => x.id === activeConnId);
      if (c) {
        c.lastUsedAt = nowIso();
        writeList(STORAGE.connections, connections);
        renderConnections();
      }
    }

    pushHistory({
      id: uid(),
      ok: true,
      startedAt,
      durationMs: data.durationMs,
      command: data.command || null,
      rowCount: typeof data.rowCount === 'number' ? data.rowCount : null,
      sql,
      connection: connectionLabel(),
    });
  } catch (err) {
    setStatus(err.message || 'Query failed.', 'bad');
    $('error').hidden = false;
    $('error').textContent = err.message || String(err);

    pushHistory({
      id: uid(),
      ok: false,
      startedAt: nowIso(),
      durationMs: null,
      command: null,
      rowCount: null,
      sql,
      connection: connectionLabel(),
      error: err.message || String(err),
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  // Load state
  connections = readList(STORAGE.connections, []);
  savedQueries = readList(STORAGE.savedQueries, []);
  history = readList(STORAGE.history, []);
  activeConnId = localStorage.getItem(STORAGE.activeConnId);
  activeQueryId = localStorage.getItem(STORAGE.activeQueryId);

  loadRemembered();

  // Collapse connection form by default if we already have usable details.
  const connDetails = $('connDetails');
  if (connDetails) {
    const hasManual =
      $('host').value.trim() || $('database').value.trim() || $('user').value.trim();
    connDetails.open = !(activeConnId || hasManual);
  }

  // Ensure active IDs still exist.
  if (activeConnId && !connections.some((c) => c.id === activeConnId)) {
    activeConnId = null;
    localStorage.removeItem(STORAGE.activeConnId);
  }
  if (activeQueryId && !savedQueries.some((q) => q.id === activeQueryId)) {
    activeQueryId = null;
    localStorage.removeItem(STORAGE.activeQueryId);
  }

  renderConnections();
  renderSavedQueries();
  renderHistory();
  updateConnUi();

  // Connection profiles
  $('btnSaveConn').addEventListener('click', () => {
    const name = $('connName').value.trim();
    if (!name) {
      setStatus('Profile name is required.', 'bad');
      return;
    }

    // Never store url/password.
    const c = getConnection();
    if (!c.host || !c.database || !c.user) {
      setStatus('Host, database, and user are required to save a profile.', 'bad');
      return;
    }
    const base = {
      name,
      host: c.host,
      port: c.port,
      database: c.database,
      user: c.user,
      sslEnabled: c.ssl.enabled,
      sslRejectUnauthorized: c.ssl.rejectUnauthorized,
      caPem: c.ssl.caPem,
    };

    if (activeConnId && connections.some((x) => x.id === activeConnId)) {
      const existing = connections.find((x) => x.id === activeConnId);
      Object.assign(existing, base, { updatedAt: nowIso() });
      existing.lastUsedAt = nowIso();
      setStatus(`Updated connection profile: ${name}`, 'ok');
    } else {
      const id = uid();
      activeConnId = id;
      localStorage.setItem(STORAGE.activeConnId, activeConnId);
      connections.push({
        id,
        ...base,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        lastUsedAt: nowIso(),
      });
      setStatus(`Saved connection profile: ${name}`, 'ok');
    }

    writeList(STORAGE.connections, connections);
    renderConnections();
    updateConnUi();
  });

  $('btnNewConn').addEventListener('click', () => {
    activeConnId = null;
    localStorage.removeItem(STORAGE.activeConnId);
    $('connName').value = '';
    $('dbUrl').value = '';
    $('host').value = '';
    $('port').value = 5432;
    $('database').value = '';
    $('user').value = '';
    $('password').value = '';
    $('sslEnabled').checked = true;
    $('sslRejectUnauthorized').checked = false;
    $('caPem').value = '';
    setStatus('New connection (unsaved)', '');
    renderConnections();
    updateConnUi();
  });

  // Saved queries
  $('btnSaveQuery').addEventListener('click', () => {
    const name = $('queryName').value.trim();
    const sql = $('sql').value;
    if (!name) {
      setStatus('Query name is required.', 'bad');
      return;
    }
    if (!sql.trim()) {
      setStatus('SQL is required to save a query.', 'bad');
      return;
    }

    if (activeQueryId && savedQueries.some((q) => q.id === activeQueryId)) {
      const q = savedQueries.find((x) => x.id === activeQueryId);
      q.name = name;
      q.sql = sql;
      q.updatedAt = nowIso();
      setStatus(`Updated saved query: ${name}`, 'ok');
    } else {
      const id = uid();
      activeQueryId = id;
      localStorage.setItem(STORAGE.activeQueryId, activeQueryId);
      savedQueries.unshift({
        id,
        name,
        sql,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        lastRunAt: null,
      });
      setStatus(`Saved query: ${name}`, 'ok');
    }

    writeList(STORAGE.savedQueries, savedQueries);
    renderSavedQueries();
  });

  $('btnClearQuery').addEventListener('click', () => {
    activeQueryId = null;
    localStorage.removeItem(STORAGE.activeQueryId);
    $('queryName').value = '';
    $('sql').value = '';
    setStatus('Cleared editor', '');
    renderSavedQueries();
  });

  $('btnClearHistory').addEventListener('click', () => {
    const ok = confirm('Clear query history?');
    if (!ok) return;
    history = [];
    writeList(STORAGE.history, history);
    renderHistory();
    setStatus('History cleared', '');
  });

  $('btnPing').addEventListener('click', () => ping().catch((e) => setStatus(e.message, 'bad')));
  $('btnRun').addEventListener('click', () => run());

  // Cmd/Ctrl+Enter runs query.
  $('sql').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run();
  });

  // Cmd/Ctrl+S saves query.
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      $('btnSaveQuery').click();
    }
  });

  // Keep connection summary live as the user types.
  ['host', 'port', 'database', 'user'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', () => updateConnUi());
  });
});
