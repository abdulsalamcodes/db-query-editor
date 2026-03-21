function $(id) {
  return document.getElementById(id);
}

const STORAGE = {
  lastForm: "db-query-editor.connection",
  connections: "dbqe.connections",
  savedQueries: "dbqe.savedQueries",
  history: "dbqe.history",
  activeConnId: "dbqe.activeConnId",
  activeQueryId: "dbqe.activeQueryId",
  workspace: "dbqe.workspace",
  runtimeConnection: "dbqe.runtimeConnection",
};

function nowIso() {
  return new Date().toISOString();
}

function uid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `id_${Math.random().toString(16).slice(2)}_${Date.now()}`;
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
  const value = raw ? safeJsonParse(raw) : null;
  return Array.isArray(value) ? value : fallback;
}

function writeList(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function setStatus(text, kind) {
  const el = $("status");
  if (!el) return;
  el.textContent = text || "";
  el.className = "status-msg" + (kind ? " " + kind : "");
}

let activeConnId = null;
let activeQueryId = null;
let connections = [];
let savedQueries = [];
let history = [];
let tables = [];
let filteredTables = [];
let selectedTable = null;
let activeWorkspace = "browser";
let activeSidebar = "browser";
let connectionModalOpen = false;

function setText(id, text) {
  const el = $(id);
  if (el) el.textContent = text;
}

function setConnectionState(kind, text) {
  const dot = $("connDot");
  const indicator = $("connIndicator");
  const label = $("connStatusLabel");

  if (dot) {
    dot.classList.remove("ok", "bad");
    if (kind === "ok" || kind === "bad") {
      dot.classList.add(kind);
    }
  }

  if (indicator) {
    indicator.classList.toggle("connected", kind === "ok");
  }

  if (label) {
    label.textContent = text;
  }
}

function syncNavState() {
  const navButtons = {
    browser: $("navBrowserBtn"),
    editor: $("navEditorBtn"),
    conn: $("navConnBtn"),
  };

  Object.entries(navButtons).forEach(([key, el]) => {
    if (!el) return;
    const active =
      key === "conn" ? connectionModalOpen : key === activeSidebar;
    el.classList.toggle("is-active", active);
  });
}

function openConnectionModal() {
  $("connectionModal").classList.remove("hidden");
  $("connectionModal").setAttribute("aria-hidden", "false");
  connectionModalOpen = true;
  syncNavState();
}

function closeConnectionModal() {
  $("connectionModal").classList.add("hidden");
  $("connectionModal").setAttribute("aria-hidden", "true");
  connectionModalOpen = false;
  syncNavState();
}

function applyConnectionToForm(connection = {}, options = {}) {
  const { clearSecret = false } = options;

  $("connName").value = connection.name || "";
  $("dbUrl").value = clearSecret ? "" : connection.url || "";
  $("host").value = connection.host || "";
  $("port").value = connection.port || 5432;
  $("database").value = connection.database || "";
  $("user").value = connection.user || "";
  $("password").value = clearSecret ? "" : connection.password || "";
  $("sslEnabled").checked =
    typeof connection.sslEnabled === "boolean"
      ? connection.sslEnabled
      : Boolean(connection.ssl?.enabled);
  $("sslRejectUnauthorized").checked =
    typeof connection.sslRejectUnauthorized === "boolean"
      ? connection.sslRejectUnauthorized
      : Boolean(connection.ssl?.rejectUnauthorized);
  $("caPem").value =
    connection.caPem ||
    (typeof connection.ssl?.caPem === "string" ? connection.ssl.caPem : "");
}

function readRuntimeConnection() {
  const raw = sessionStorage.getItem(STORAGE.runtimeConnection);
  return raw ? safeJsonParse(raw) : null;
}

function writeRuntimeConnection(connection) {
  sessionStorage.setItem(STORAGE.runtimeConnection, JSON.stringify(connection));
}

function clearRuntimeConnection() {
  sessionStorage.removeItem(STORAGE.runtimeConnection);
}

function loadRemembered() {
  const raw = localStorage.getItem(STORAGE.lastForm);
  const data = raw ? safeJsonParse(raw) : null;
  if (!data) return;

  applyConnectionToForm(data, { clearSecret: true });
  $("remember").checked = true;
}

function maybeRemember(connection) {
  if (!$("remember").checked) {
    localStorage.removeItem(STORAGE.lastForm);
    return;
  }

  localStorage.setItem(
    STORAGE.lastForm,
    JSON.stringify({
      host: connection.host,
      port: connection.port,
      database: connection.database,
      user: connection.user,
      sslEnabled: connection.ssl.enabled,
      sslRejectUnauthorized: connection.ssl.rejectUnauthorized,
      caPem: connection.ssl.caPem,
    }),
  );
}

function getConnection() {
  const url = $("dbUrl").value.trim();
  const connection = {
    url: url || undefined,
    host: $("host").value.trim(),
    port: Number($("port").value || 5432),
    database: $("database").value.trim(),
    user: $("user").value.trim(),
    password: $("password").value,
    ssl: {
      enabled: $("sslEnabled").checked,
      rejectUnauthorized: $("sslRejectUnauthorized").checked,
      caPem: $("caPem").value,
    },
  };

  maybeRemember(connection);
  writeRuntimeConnection(connection);
  return connection;
}

function connectionLabel() {
  const active = connections.find((c) => c.id === activeConnId);
  if (active?.name) return active.name;

  const host = $("host").value.trim();
  const db = $("database").value.trim();
  if (host && db) return `${host} / ${db}`;
  return host || db || "Unknown connection";
}

function computeConnSummary() {
  const active = connections.find((c) => c.id === activeConnId);
  if (active) {
    return `${active.name || "(unnamed)"} • ${active.host}:${active.port} / ${active.database}`;
  }

  const host = $("host").value.trim();
  const port = $("port").value ? Number($("port").value) : 5432;
  const db = $("database").value.trim();
  const user = $("user").value.trim();
  const parts = [];
  if (host) parts.push(`${host}:${port}`);
  if (db) parts.push(db);
  if (user) parts.push(`as ${user}`);
  return parts.length ? parts.join(" / ") : "Not configured";
}

function updateConnUi() {
  const summary = computeConnSummary();
  const active = connections.find((c) => c.id === activeConnId);
  const configured = Boolean(active || hasUsableConnection());
  setText("activeConn", configured ? "Connected" : "Connect");

  const trigger = $("openConnectionModal");
  if (trigger) {
    trigger.title = summary;
    trigger.classList.toggle("is-connected", configured);
  }

  if (active) {
    setConnectionState(
      "ok",
      `${active.name || "(unnamed)"} • ${active.host}:${active.port} / ${active.database}`,
    );
  } else {
    setConnectionState(null, summary);
  }
}

function clearTable(tableId) {
  const table = $(tableId);
  table.querySelector("thead").innerHTML = "";
  table.querySelector("tbody").innerHTML = "";
}

function clearBrowserResults() {
  setText("meta", "");
  setText(
    "dataTitle",
    selectedTable
    ? `${selectedTable.schema}.${selectedTable.name}`
    : "No table selected",
  );
  clearTable("table");
  $("dataTableWrap").classList.add("hidden");
  $("emptyBrowser").classList.remove("hidden");
  setText("rowCount", "");
}

function clearEditorResults() {
  setText("editorMeta", "");
  setText("resultTitle", "Results");
  $("error").hidden = true;
  $("error").textContent = "";
  clearTable("editorTable");
  $("editorTableWrap").classList.add("hidden");
  $("emptyEditor").classList.remove("hidden");
}

function renderTableInto(tableId, columns, rows) {
  const table = $(tableId);
  const thead = table.querySelector("thead");
  const tbody = table.querySelector("tbody");

  thead.innerHTML = "";
  tbody.innerHTML = "";

  if (!Array.isArray(columns) || columns.length === 0) return;

  const headRow = document.createElement("tr");
  columns.forEach((column) => {
    const th = document.createElement("th");
    th.textContent = column;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  rows.forEach((row) => {
    const tr = document.createElement("tr");
    columns.forEach((column) => {
      const td = document.createElement("td");
      const value = row[column];
      td.textContent =
        value === null || value === undefined ? "" : String(value);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

function renderConnections() {
  const wrap = $("connList");
  if (!wrap) return;
  wrap.innerHTML = "";

  if (connections.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "No saved connection profiles yet.";
    wrap.appendChild(empty);
    return;
  }

  connections
    .slice()
    .sort((a, b) => (b.lastUsedAt || "").localeCompare(a.lastUsedAt || ""))
    .forEach((connection) => {
      const item = document.createElement("div");
      item.className = "query-item";

      const top = document.createElement("div");
      top.className = "listItemTop";

      const left = document.createElement("div");
      const title = document.createElement("div");
      title.className = "query-item-name";
      title.textContent = connection.name || "(unnamed)";
      const sub = document.createElement("div");
      sub.className = "query-item-sub";
      sub.textContent = `${connection.host}:${connection.port} / ${connection.database} as ${connection.user}`;
      left.appendChild(title);
      left.appendChild(sub);

      const right = document.createElement("div");
      right.className = "badge";
      if (connection.id === activeConnId) {
        right.textContent = "Active";
      } else if (connection.lastUsedAt) {
        right.textContent = new Date(connection.lastUsedAt).toLocaleString();
      }

      top.appendChild(left);
      top.appendChild(right);

      const actions = document.createElement("div");
      actions.className = "query-item-btns";

      const btnLoad = document.createElement("button");
      btnLoad.className = "btn btn-mini btn-secondary";
      btnLoad.type = "button";
      btnLoad.textContent = "Load";
      btnLoad.addEventListener("click", () => {
        const runtime = readRuntimeConnection();
        const shouldUseRuntime =
          runtime &&
          runtime.host === connection.host &&
          runtime.database === connection.database &&
          runtime.user === connection.user &&
          Number(runtime.port || 5432) === Number(connection.port || 5432);

        applyConnectionToForm(
          shouldUseRuntime ? { ...connection, ...runtime } : connection,
          { clearSecret: !shouldUseRuntime },
        );
        activeConnId = connection.id;
        localStorage.setItem(STORAGE.activeConnId, activeConnId);
        updateConnUi();
        renderConnections();
        setConnectionState(
          "ok",
          `${connection.name || "(unnamed)"} • ${connection.host}:${connection.port} / ${connection.database}`,
        );
        setStatus(`Loaded connection: ${connection.name}`, "ok");
      });

      const btnUse = document.createElement("button");
      btnUse.className = "btn btn-mini btn-ghost";
      btnUse.type = "button";
      btnUse.textContent = "Set active";
      btnUse.addEventListener("click", () => {
        activeConnId = connection.id;
        connection.lastUsedAt = nowIso();
        localStorage.setItem(STORAGE.activeConnId, activeConnId);
        writeList(STORAGE.connections, connections);
        updateConnUi();
        renderConnections();
        setConnectionState(
          "ok",
          `${connection.name || "(unnamed)"} • ${connection.host}:${connection.port} / ${connection.database}`,
        );
        setStatus(`Active connection: ${connection.name || "(unnamed)"}`, "ok");
      });

      const btnDelete = document.createElement("button");
      btnDelete.className = "btn btn-mini btn-ghost";
      btnDelete.type = "button";
      btnDelete.textContent = "Delete";
      btnDelete.addEventListener("click", () => {
        const ok = confirm(
          `Delete connection profile "${connection.name || "(unnamed)"}"?`,
        );
        if (!ok) return;

        connections = connections.filter((entry) => entry.id !== connection.id);
        if (activeConnId === connection.id) {
          activeConnId = null;
          localStorage.removeItem(STORAGE.activeConnId);
        }

        writeList(STORAGE.connections, connections);
        renderConnections();
        updateConnUi();
        if (!connections.length) {
          setConnectionState(null, "Not configured");
        }
      });

      actions.appendChild(btnLoad);
      actions.appendChild(btnUse);
      actions.appendChild(btnDelete);

      item.appendChild(top);
      item.appendChild(actions);
      wrap.appendChild(item);
    });
}

function renderSavedQueries() {
  const wrap = $("savedList");
  if (!wrap) return;
  wrap.innerHTML = "";

  if (savedQueries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "No saved queries yet.";
    wrap.appendChild(empty);
    return;
  }

  savedQueries
    .slice()
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
    .forEach((query) => {
      const item = document.createElement("div");
      item.className = "query-item";

      const top = document.createElement("div");
      top.className = "listItemTop";

      const left = document.createElement("div");
      const title = document.createElement("div");
      title.className = "query-item-name";
      title.textContent = query.name || "(unnamed)";
      const sub = document.createElement("div");
      sub.className = "query-item-sub";
      sub.textContent =
        String(query.sql || "")
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 120) || "(empty)";
      left.appendChild(title);
      left.appendChild(sub);

      const right = document.createElement("div");
      right.className = "badge";
      if (query.id === activeQueryId) {
        right.textContent = "Editing";
      } else if (query.lastRunAt) {
        right.textContent = `Last run ${new Date(query.lastRunAt).toLocaleString()}`;
      }

      top.appendChild(left);
      top.appendChild(right);

      const actions = document.createElement("div");
      actions.className = "query-item-btns";

      const btnLoad = document.createElement("button");
      btnLoad.className = "btn btn-mini btn-secondary";
      btnLoad.type = "button";
      btnLoad.textContent = "Load";
      btnLoad.addEventListener("click", () => {
        $("queryName").value = query.name || "";
        $("sql").value = query.sql || "";
        activeQueryId = query.id;
        localStorage.setItem(STORAGE.activeQueryId, activeQueryId);
        renderSavedQueries();
        setWorkspace("editor");
        setStatus(`Loaded query: ${query.name}`, "");
      });

      const btnRun = document.createElement("button");
      btnRun.className = "btn btn-mini btn-primary";
      btnRun.type = "button";
      btnRun.textContent = "Run";
      btnRun.addEventListener("click", async () => {
        $("queryName").value = query.name || "";
        $("sql").value = query.sql || "";
        activeQueryId = query.id;
        localStorage.setItem(STORAGE.activeQueryId, activeQueryId);
        renderSavedQueries();
        setWorkspace("editor");
        await runQuery();
      });

      const btnDelete = document.createElement("button");
      btnDelete.className = "btn btn-mini btn-ghost";
      btnDelete.type = "button";
      btnDelete.textContent = "Delete";
      btnDelete.addEventListener("click", () => {
        const ok = confirm(
          `Delete saved query "${query.name || "(unnamed)"}"?`,
        );
        if (!ok) return;

        savedQueries = savedQueries.filter((entry) => entry.id !== query.id);
        if (activeQueryId === query.id) {
          activeQueryId = null;
          localStorage.removeItem(STORAGE.activeQueryId);
          $("queryName").value = "";
        }

        writeList(STORAGE.savedQueries, savedQueries);
        renderSavedQueries();
      });

      actions.appendChild(btnLoad);
      actions.appendChild(btnRun);
      actions.appendChild(btnDelete);

      item.appendChild(top);
      item.appendChild(actions);
      wrap.appendChild(item);
    });
}

function renderHistory() {
  const wrap = $("historyList");
  if (!wrap) return;
  wrap.innerHTML = "";

  if (history.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent = "No history yet.";
    wrap.appendChild(empty);
    return;
  }

  history.forEach((entry) => {
    const item = document.createElement("div");
    item.className = "query-item";

    const top = document.createElement("div");
    top.className = "listItemTop";

    const left = document.createElement("div");
    const title = document.createElement("div");
    title.className = "query-item-name";
    title.textContent = entry.connection || "Unknown connection";
    const sub = document.createElement("div");
    sub.className = "query-item-sub";
    sub.textContent =
      String(entry.sql || "")
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 140) || "(empty)";
    left.appendChild(title);
    left.appendChild(sub);

    const right = document.createElement("div");
    right.className = "badge";
    const when = entry.startedAt
      ? new Date(entry.startedAt).toLocaleString()
      : "";
    const duration =
      typeof entry.durationMs === "number" ? `${entry.durationMs}ms` : "";
    const rows =
      typeof entry.rowCount === "number" ? `${entry.rowCount} rows` : "";
    right.textContent = [when, duration, rows].filter(Boolean).join(" • ");

    top.appendChild(left);
    top.appendChild(right);

    const actions = document.createElement("div");
    actions.className = "query-item-btns";

    const btnLoad = document.createElement("button");
    btnLoad.className = "btn btn-mini btn-secondary";
    btnLoad.type = "button";
    btnLoad.textContent = "Load";
    btnLoad.addEventListener("click", () => {
      $("sql").value = entry.sql || "";
      setWorkspace("editor");
      setStatus("Loaded from history", "");
    });

    const btnRun = document.createElement("button");
    btnRun.className = "btn btn-mini btn-primary";
    btnRun.type = "button";
    btnRun.textContent = "Run";
    btnRun.addEventListener("click", async () => {
      $("sql").value = entry.sql || "";
      setWorkspace("editor");
      await runQuery();
    });

    actions.appendChild(btnLoad);
    actions.appendChild(btnRun);

    item.appendChild(top);
    item.appendChild(actions);
    wrap.appendChild(item);
  });
}

function pushHistory(entry) {
  history.unshift(entry);
  if (history.length > 50) {
    history = history.slice(0, 50);
  }
  writeList(STORAGE.history, history);
  renderHistory();
}

function renderTables() {
  const wrap = $("tableList");
  if (!wrap) return;
  const search = $("tableSearch").value.trim().toLowerCase();
  filteredTables = tables.filter((table) => {
    const label = `${table.schema}.${table.name}`.toLowerCase();
    return label.includes(search);
  });

  setText("tableCount", String(filteredTables.length));
  wrap.innerHTML = "";

  if (filteredTables.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint";
    empty.textContent =
      tables.length === 0
        ? "No tables loaded yet."
        : "No tables match this search.";
    wrap.appendChild(empty);
    return;
  }

  filteredTables.forEach((table) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className =
      "table-item" +
      (selectedTable &&
      selectedTable.schema === table.schema &&
      selectedTable.name === table.name
        ? " is-active"
        : "");

    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("width", "12");
    icon.setAttribute("height", "12");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "1.6");
    icon.innerHTML =
      '<rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M3 9h18M9 9v12"></path>';

    const left = document.createElement("span");
    left.textContent = table.name;
    left.title = `${table.schema}.${table.name}`;

    const rows = document.createElement("span");
    rows.className = "tableRows";
    rows.textContent =
      typeof table.estimated_rows === "number"
        ? `~${table.estimated_rows}`
        : table.schema;

    button.dataset.table = `${table.schema}.${table.name}`;
    button.appendChild(icon);
    button.appendChild(left);
    button.appendChild(rows);
    button.addEventListener("click", () => loadTableData(table));
    wrap.appendChild(button);
  });
}

function renderTabs() {
  const list = $("tabList");
  const placeholder = $("tabPlaceholder");
  if (!list) return;

  Array.from(list.querySelectorAll(".tab-item")).forEach((tab) => tab.remove());

  if (!selectedTable) {
    if (placeholder) placeholder.style.display = "";
    return;
  }

  if (placeholder) placeholder.style.display = "none";

  const tableName = `${selectedTable.schema}.${selectedTable.name}`;
  const tab = document.createElement("button");
  tab.type = "button";
  tab.className = "tab-item is-active";
  tab.dataset.tab = tableName;
  tab.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="M3 9h18M9 9v12"></path></svg>' +
    tableName;
  list.appendChild(tab);
}

function switchSidebar(sidebar) {
  activeSidebar = ["browser", "editor"].includes(sidebar)
    ? sidebar
    : "browser";

  const sidebars = {
    browser: $("tableRail"),
    editor: $("queryRail"),
  };

  Object.entries(sidebars).forEach(([key, el]) => {
    if (el) el.classList.toggle("hidden", key !== activeSidebar);
  });
  syncNavState();
}

function setWorkspace(workspace, sidebar = workspace) {
  activeWorkspace = workspace === "editor" ? "editor" : "browser";
  localStorage.setItem(STORAGE.workspace, activeWorkspace);

  const isBrowser = activeWorkspace === "browser";
  $("browserView").classList.toggle("hidden", !isBrowser);
  $("editorView").classList.toggle("hidden", isBrowser);
  switchSidebar(sidebar);
}

async function ping() {
  setStatus("Testing connection...", "");
  clearBrowserResults();
  clearEditorResults();
  const data = await postJson("/api/ping", { connection: getConnection() });
  setStatus("Connection OK", "ok");
  setText("meta", `Connected in ${data.durationMs}ms`);
  setConnectionState("ok", computeConnSummary());
  await loadTables({ preserveSelection: false });
  switchSidebar("browser");
  setWorkspace("browser", "browser");
}

async function loadTables(options = {}) {
  const { preserveSelection = true } = options;
  const data = await postJson("/api/tables", { connection: getConnection() });
  tables = Array.isArray(data.tables) ? data.tables : [];

  if (
    preserveSelection &&
    selectedTable &&
    tables.some(
      (table) =>
        table.schema === selectedTable.schema &&
        table.name === selectedTable.name,
    )
  ) {
    selectedTable = tables.find(
      (table) =>
        table.schema === selectedTable.schema &&
        table.name === selectedTable.name,
    );
  } else {
    selectedTable = null;
    clearBrowserResults();
  }

  renderTables();
  renderTabs();
  setStatus(`Loaded ${tables.length} tables`, "ok");
}

async function loadTableData(table) {
  selectedTable = table;
  renderTables();
  renderTabs();
  clearBrowserResults();
  setText("dataTitle", `${table.schema}.${table.name}`);
  $("emptyBrowser").classList.remove("hidden");
  $("emptyBrowser").textContent = `Loading ${table.schema}.${table.name}...`;

  try {
    const data = await postJson("/api/table-data", {
      connection: getConnection(),
      schema: table.schema,
      table: table.name,
    });

    renderTableInto("table", data.columns, data.rows);
    $("dataTableWrap").classList.remove("hidden");
    $("emptyBrowser").classList.add("hidden");
    setText("meta", `${data.rowCount ?? 0} rows • ${data.durationMs}ms`);
    setText("rowCount", `${data.rowCount ?? 0} rows`);
    setStatus(`Loaded table: ${table.schema}.${table.name}`, "ok");
  } catch (err) {
    clearBrowserResults();
    $("emptyBrowser").textContent = err.message || "Could not load table data.";
    setStatus(err.message || "Could not load table data.", "bad");
  }
}

async function runQuery() {
  const sql = $("sql").value;
  if (!sql.trim()) {
    setStatus("SQL is required.", "bad");
    return;
  }

  setWorkspace("editor");
  setStatus("Running query...", "");
  clearEditorResults();

  try {
    const startedAt = nowIso();
    const data = await postJson("/api/query", {
      connection: getConnection(),
      sql,
    });
    setText("resultTitle", data.command || "Results");
    setText(
      "editorMeta",
      `${data.command || "OK"} • ${data.rowCount ?? 0} rows • ${data.durationMs}ms`,
    );
    renderTableInto("editorTable", data.columns, data.rows);
    $("editorTableWrap").classList.remove("hidden");
    $("emptyEditor").classList.add("hidden");
    setStatus("Done", "ok");

    if (activeQueryId) {
      const query = savedQueries.find((entry) => entry.id === activeQueryId);
      if (query) {
        query.lastRunAt = nowIso();
        query.updatedAt = nowIso();
        writeList(STORAGE.savedQueries, savedQueries);
        renderSavedQueries();
      }
    }

    if (activeConnId) {
      const connection = connections.find((entry) => entry.id === activeConnId);
      if (connection) {
        connection.lastUsedAt = nowIso();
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
      rowCount: typeof data.rowCount === "number" ? data.rowCount : null,
      sql,
      connection: connectionLabel(),
    });
  } catch (err) {
    $("error").hidden = false;
    $("error").textContent = err.message || String(err);
    setStatus(err.message || "Query failed.", "bad");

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

function handleSaveConnection() {
  const name = $("connName").value.trim();
  if (!name) {
    setStatus("Profile name is required.", "bad");
    return;
  }

  const connection = getConnection();
  if (!connection.host || !connection.database || !connection.user) {
    setStatus(
      "Host, database, and user are required to save a profile.",
      "bad",
    );
    return;
  }

  const base = {
    name,
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    sslEnabled: connection.ssl.enabled,
    sslRejectUnauthorized: connection.ssl.rejectUnauthorized,
    caPem: connection.ssl.caPem,
  };

  if (activeConnId && connections.some((entry) => entry.id === activeConnId)) {
    const existing = connections.find((entry) => entry.id === activeConnId);
    Object.assign(existing, base, {
      updatedAt: nowIso(),
      lastUsedAt: nowIso(),
    });
    setStatus(`Updated connection profile: ${name}`, "ok");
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
    setStatus(`Saved connection profile: ${name}`, "ok");
  }

  writeList(STORAGE.connections, connections);
  renderConnections();
  updateConnUi();
  setConnectionState("ok", computeConnSummary());
  closeConnectionModal();
}

function handleNewConnection() {
  activeConnId = null;
  localStorage.removeItem(STORAGE.activeConnId);
  clearRuntimeConnection();
  $("connName").value = "";
  $("dbUrl").value = "";
  $("host").value = "";
  $("port").value = 5432;
  $("database").value = "";
  $("user").value = "";
  $("password").value = "";
  $("sslEnabled").checked = true;
  $("sslRejectUnauthorized").checked = false;
  $("caPem").value = "";
  updateConnUi();
  renderConnections();
  setConnectionState(null, "Not configured");
  setStatus("New connection (unsaved)", "");
}

function handleSaveQuery() {
  const name = $("queryName").value.trim();
  const sql = $("sql").value;

  if (!name) {
    setStatus("Query name is required.", "bad");
    return;
  }

  if (!sql.trim()) {
    setStatus("SQL is required to save a query.", "bad");
    return;
  }

  if (
    activeQueryId &&
    savedQueries.some((query) => query.id === activeQueryId)
  ) {
    const query = savedQueries.find((entry) => entry.id === activeQueryId);
    query.name = name;
    query.sql = sql;
    query.updatedAt = nowIso();
    setStatus(`Updated saved query: ${name}`, "ok");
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
    setStatus(`Saved query: ${name}`, "ok");
  }

  writeList(STORAGE.savedQueries, savedQueries);
  renderSavedQueries();
}

function handleClearQuery() {
  activeQueryId = null;
  localStorage.removeItem(STORAGE.activeQueryId);
  $("queryName").value = "";
  $("sql").value = "";
  clearEditorResults();
  setStatus("Cleared editor", "");
  renderSavedQueries();
}

function handleClearHistory() {
  const ok = confirm("Clear query history?");
  if (!ok) return;

  history = [];
  writeList(STORAGE.history, history);
  renderHistory();
  setStatus("History cleared", "");
}

function hasUsableConnection() {
  const url = $("dbUrl").value.trim();
  if (url) return true;

  return Boolean(
    $("host").value.trim() &&
      $("database").value.trim() &&
      $("user").value.trim(),
  );
}

document.addEventListener("DOMContentLoaded", () => {
  connections = readList(STORAGE.connections, []);
  savedQueries = readList(STORAGE.savedQueries, []);
  history = readList(STORAGE.history, []);
  activeConnId = localStorage.getItem(STORAGE.activeConnId);
  activeQueryId = localStorage.getItem(STORAGE.activeQueryId);
  activeWorkspace = localStorage.getItem(STORAGE.workspace) || "browser";

  if (
    activeConnId &&
    !connections.some((connection) => connection.id === activeConnId)
  ) {
    activeConnId = null;
    localStorage.removeItem(STORAGE.activeConnId);
  }

  if (
    activeQueryId &&
    !savedQueries.some((query) => query.id === activeQueryId)
  ) {
    activeQueryId = null;
    localStorage.removeItem(STORAGE.activeQueryId);
  }

  const activeConnection = activeConnId
    ? connections.find((connection) => connection.id === activeConnId)
    : null;
  const runtimeConnection = readRuntimeConnection();

  if (activeConnection) {
    const shouldUseRuntime =
      runtimeConnection &&
      runtimeConnection.host === activeConnection.host &&
      runtimeConnection.database === activeConnection.database &&
      runtimeConnection.user === activeConnection.user &&
      Number(runtimeConnection.port || 5432) ===
        Number(activeConnection.port || 5432);

    applyConnectionToForm(
      shouldUseRuntime
        ? { ...activeConnection, ...runtimeConnection }
        : activeConnection,
      { clearSecret: !shouldUseRuntime },
    );
  } else if (runtimeConnection) {
    applyConnectionToForm(runtimeConnection);
  } else {
    loadRemembered();
  }

  renderConnections();
  renderSavedQueries();
  renderHistory();
  renderTables();
  renderTabs();
  updateConnUi();
  setWorkspace(activeWorkspace);
  clearBrowserResults();
  clearEditorResults();

  if (hasUsableConnection()) {
    loadTables({ preserveSelection: true }).catch(() => {
      setConnectionState(null, computeConnSummary());
    });
  }

  $("btnSaveConn").addEventListener("click", handleSaveConnection);
  $("btnNewConn").addEventListener("click", handleNewConnection);
  $("btnSaveQuery").addEventListener("click", handleSaveQuery);
  $("btnClearQuery").addEventListener("click", handleClearQuery);
  $("btnClearHistory").addEventListener("click", handleClearHistory);
  $("btnPing").addEventListener("click", () =>
    ping().catch((err) => setStatus(err.message, "bad")),
  );
  $("btnRun").addEventListener("click", () => runQuery());
  $("btnRefreshTables").addEventListener("click", () =>
    loadTables().catch((err) =>
      setStatus(err.message || "Could not load tables.", "bad"),
    ),
  );
  $("tableSearch").addEventListener("input", renderTables);
  $("navBrowserBtn").addEventListener("click", () => setWorkspace("browser"));
  $("navEditorBtn").addEventListener("click", () => setWorkspace("editor"));
  $("navConnBtn").addEventListener("click", openConnectionModal);
  $("openConnectionModal").addEventListener("click", openConnectionModal);
  $("closeConnectionModal").addEventListener("click", closeConnectionModal);
  $("connectionModalBackdrop").addEventListener("click", closeConnectionModal);

  $("sql").addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      runQuery();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      (event.key === "s" || event.key === "S")
    ) {
      event.preventDefault();
      handleSaveQuery();
    }
    if (event.key === "Escape" && connectionModalOpen) {
      closeConnectionModal();
    }

  });

  ["host", "port", "database", "user"].forEach((id) => {
    const el = $(id);
    el.addEventListener("input", updateConnUi);
  });
});
