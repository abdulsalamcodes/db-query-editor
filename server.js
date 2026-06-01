/* eslint-disable no-console */
const path = require('path');
const fs = require('fs');
const os = require('os');
const express = require('express');
const { Client } = require('pg');
const { NodeSSH } = require('node-ssh');

const app = express();
app.disable('x-powered-by');

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function buildPgConfig(connection) {
  if (!connection || typeof connection !== 'object') {
    throw new Error('Missing connection details.');
  }

  const sslEnabled = Boolean(connection.ssl?.enabled);
  const rejectUnauthorized = Boolean(connection.ssl?.rejectUnauthorized);
  const caPem =
    typeof connection.ssl?.caPem === 'string' && connection.ssl.caPem.trim().length > 0
      ? connection.ssl.caPem
      : undefined;

  const ssl = sslEnabled
    ? {
        rejectUnauthorized,
        ...(caPem ? { ca: caPem } : {}),
      }
    : undefined;

  // Prefer URL if provided.
  if (typeof connection.url === 'string' && connection.url.trim().length > 0) {
    return {
      connectionString: connection.url.trim(),
      ssl,
      application_name: 'db-query-editor',
    };
  }

  const host = String(connection.host || '').trim();
  const database = String(connection.database || '').trim();
  const user = String(connection.user || '').trim();
  const password = String(connection.password || '').trim();
  const port = connection.port ? Number(connection.port) : 5432;

  if (!host || !database || !user) {
    throw new Error('Host, database, and user are required (or provide DATABASE_URL).');
  }

  return {
    host,
    port,
    database,
    user,
    password,
    ssl,
    application_name: 'db-query-editor',
  };
}

async function runQuery({ connection, sql }) {
  const client = new Client(buildPgConfig(connection));
  const startedAt = Date.now();
  try {
    await client.connect();

    // Basic safety: ensure queries don't hang forever.
    // 15s is a reasonable default for interactive use.
    await client.query(`SET statement_timeout TO '15s'`);

    const result = await client.query(sql);
    return {
      ok: true,
      durationMs: Date.now() - startedAt,
      command: result.command,
      rowCount: result.rowCount ?? null,
      columns: (result.fields || []).map((f) => f.name),
      rows: Array.isArray(result.rows) ? result.rows : [],
    };
  } finally {
    try {
      await client.end();
    } catch {
      // ignore
    }
  }
}

function quoteIdentifier(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Invalid identifier.');
  }

  return `"${value.replace(/"/g, '""')}"`;
}

async function listTables(connection) {
  const sql = `
    SELECT
      t.table_schema AS schema,
      t.table_name AS name,
      COALESCE(s.n_live_tup::bigint, 0) AS estimated_rows
    FROM information_schema.tables t
    LEFT JOIN pg_stat_user_tables s
      ON s.schemaname = t.table_schema
     AND s.relname = t.table_name
    WHERE t.table_type = 'BASE TABLE'
      AND t.table_schema NOT IN ('pg_catalog', 'information_schema')
    ORDER BY t.table_schema, t.table_name
  `;

  const result = await runQuery({ connection, sql });
  return {
    ok: true,
    durationMs: result.durationMs,
    tables: result.rows,
  };
}

async function getTableRows(connection, schema, table) {
  const qualifiedTable = `${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;
  const sql = `SELECT * FROM ${qualifiedTable}`;
  const result = await runQuery({ connection, sql });

  return {
    ok: true,
    durationMs: result.durationMs,
    command: result.command,
    rowCount: result.rowCount ?? result.rows.length,
    columns: result.columns,
    rows: result.rows,
  };
}

app.post('/api/ping', async (req, res) => {
  try {
    const out = await runQuery({ connection: req.body?.connection, sql: 'SELECT 1 AS ok' });
    res.json(out);
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'Connection failed.' });
  }
});

app.post('/api/query', async (req, res) => {
  try {
    const sql = typeof req.body?.sql === 'string' ? req.body.sql : '';
    if (!sql.trim()) throw new Error('SQL is required.');

    const out = await runQuery({ connection: req.body?.connection, sql });
    res.json(out);
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'Query failed.' });
  }
});

app.post('/api/tables', async (req, res) => {
  try {
    const out = await listTables(req.body?.connection);
    res.json(out);
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'Could not load tables.' });
  }
});

app.post('/api/table-data', async (req, res) => {
  try {
    const schema = String(req.body?.schema || '').trim();
    const table = String(req.body?.table || '').trim();

    if (!schema || !table) {
      throw new Error('Schema and table are required.');
    }

    const out = await getTableRows(req.body?.connection, schema, table);
    res.json(out);
  } catch (err) {
    res.status(400).json({ ok: false, error: err?.message || 'Could not load table data.' });
  }
});

// ── SERVER MANAGER ────────────────────────────────────────────────────────────

const SERVER_CONFIG_PATH = path.join(os.homedir(), '.dbqe-server-config.json');

function readServerConfig() {
  try { return JSON.parse(fs.readFileSync(SERVER_CONFIG_PATH, 'utf8')); } catch { return null; }
}

function writeServerConfig(config) {
  fs.writeFileSync(SERVER_CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
}

const NVM_INIT = 'export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh";';
const bash = (cmd) => `bash -lc ${JSON.stringify(`${NVM_INIT} ${cmd}`)}`;

async function createSSHConn(config) {
  const ssh = new NodeSSH();
  const keyPath = config.keyPath ? config.keyPath.replace(/^~/, os.homedir()) : null;
  await ssh.connect({
    host: config.host,
    username: config.user,
    port: Number(config.port) || 22,
    ...(keyPath ? { privateKeyPath: keyPath } : {}),
    ...(config.password ? { password: config.password } : {}),
    readyTimeout: 10000,
    hostVerifier: () => true,
  });
  return ssh;
}

const stripAnsi = (s) => s.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');

app.get('/api/server/config', (req, res) => {
  res.json({ ok: true, config: readServerConfig() || {} });
});

app.post('/api/server/config', (req, res) => {
  try {
    const { host, user, port, keyPath, envPath } = req.body || {};
    if (!host || !user) throw new Error('Host and user are required.');
    writeServerConfig({ host: host.trim(), user: user.trim(), port: port || 22, keyPath: keyPath || '', envPath: envPath || '' });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/server/connect', async (req, res) => {
  try {
    const config = readServerConfig();
    if (!config?.host) throw new Error('No server config saved. Fill in SSH details first.');
    const ssh = await createSSHConn(config);
    const r = await ssh.execCommand('hostname');
    ssh.dispose();
    res.json({ ok: true, hostname: r.stdout.trim() || 'connected' });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/server/stats', async (req, res) => {
  try {
    const config = readServerConfig();
    if (!config?.host) throw new Error('No server config saved.');
    const ssh = await createSSHConn(config);
    const [disk, mem, load] = await Promise.all([
      ssh.execCommand(bash('df -h / | tail -1')),
      ssh.execCommand(bash('free -m | grep Mem:')),
      ssh.execCommand(bash('uptime')),
    ]);
    ssh.dispose();

    const dp = disk.stdout.trim().split(/\s+/);
    const diskStr = dp.length >= 5 ? `${dp[2]} used / ${dp[1]} total (${dp[4]})` : disk.stdout.trim() || '—';

    const mp = mem.stdout.trim().split(/\s+/);
    const memStr = mp.length >= 3 ? `${mp[2]} MB used / ${mp[1]} MB total` : mem.stdout.trim() || '—';

    const loadMatch = load.stdout.match(/load average[s]?:\s*([\d., ]+)/i);
    const loadStr = loadMatch ? `load avg: ${loadMatch[1].trim()}` : load.stdout.trim() || '—';

    res.json({ ok: true, disk: diskStr, memory: memStr, load: loadStr });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/server/pm2/list', async (req, res) => {
  try {
    const config = readServerConfig();
    if (!config?.host) throw new Error('No server config saved.');
    const ssh = await createSSHConn(config);
    const r = await ssh.execCommand(bash('pm2 jlist'));
    ssh.dispose();
    let procs = [];
    try {
      const s = r.stdout.indexOf('[');
      const e = r.stdout.lastIndexOf(']');
      if (s === -1 || e === -1) throw new Error('no JSON');
      procs = JSON.parse(r.stdout.slice(s, e + 1));
    } catch { throw new Error('pm2 jlist parse failed. Is PM2 installed?'); }
    res.json({
      ok: true,
      processes: procs.map((p) => ({
        id: p.pm_id,
        name: p.name,
        status: p.pm2_env?.status || 'unknown',
        cpu: p.monit?.cpu ?? 0,
        memory: Math.round((p.monit?.memory ?? 0) / 1024 / 1024),
        restarts: p.pm2_env?.restart_time ?? 0,
      })),
    });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/server/pm2/restart', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) throw new Error('App name is required.');
    const config = readServerConfig();
    if (!config?.host) throw new Error('No server config saved.');
    const ssh = await createSSHConn(config);
    const r = await ssh.execCommand(bash(`pm2 restart "${name}"`));
    ssh.dispose();
    if (r.code !== 0 && r.stderr) throw new Error(r.stderr);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/server/pm2/logs', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (data) => { try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch {} };
  let ssh = null;
  let execStream = null;
  let done = false;

  const cleanup = () => {
    if (done) return;
    done = true;
    try { execStream?.destroy(); } catch {}
    try { ssh?.dispose(); } catch {}
    try { res.end(); } catch {}
  };

  req.on('close', cleanup);

  try {
    const config = readServerConfig();
    if (!config?.host) { send({ error: 'No server config saved.' }); return cleanup(); }
    ssh = await createSSHConn(config);

    const appName = (req.query.app || '').replace(/[^a-zA-Z0-9_\-.]/g, '');
    const lines = Math.min(parseInt(req.query.lines || '100', 10), 500);
    const cmd = bash(appName
      ? `pm2 logs "${appName}" --raw --lines ${lines} --nocolor 2>&1`
      : `pm2 logs --raw --lines ${lines} --nocolor 2>&1`);

    ssh.connection.exec(cmd, (err, stream) => {
      if (err) { send({ error: err.message }); return cleanup(); }
      execStream = stream;
      const onData = (chunk) => {
        chunk.toString().split('\n').forEach((line) => {
          const cleaned = stripAnsi(line);
          if (cleaned.trim()) send({ line: cleaned });
        });
      };
      stream.on('data', onData);
      stream.stderr.on('data', onData);
      stream.on('close', cleanup);
    });
  } catch (err) {
    send({ error: err.message });
    cleanup();
  }
});

app.get('/api/server/env/read', async (req, res) => {
  try {
    const config = readServerConfig();
    if (!config?.host) throw new Error('No server config saved.');
    if (!config.envPath) throw new Error('No .env path configured in SSH settings.');
    const ssh = await createSSHConn(config);
    const r = await ssh.execCommand(`cat "${config.envPath}"`);
    ssh.dispose();
    if (r.code !== 0) throw new Error(r.stderr || `Cannot read ${config.envPath}`);
    res.json({ ok: true, content: r.stdout });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/server/env/write', async (req, res) => {
  try {
    const content = typeof req.body?.content === 'string' ? req.body.content : null;
    if (content === null) throw new Error('Content is required.');
    const config = readServerConfig();
    if (!config?.host) throw new Error('No server config saved.');
    if (!config.envPath) throw new Error('No .env path configured in SSH settings.');
    const tmpPath = path.join(os.tmpdir(), `.env.dbqe.${Date.now()}`);
    fs.writeFileSync(tmpPath, content, 'utf8');
    const ssh = await createSSHConn(config);
    await ssh.putFile(tmpPath, config.envPath);
    ssh.dispose();
    fs.unlink(tmpPath, () => {});
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// ── END SERVER MANAGER ────────────────────────────────────────────────────────

const port = process.env.PORT ? Number(process.env.PORT) : 7788;
app.listen(port, '127.0.0.1', () => {
  console.log(`DB Query Editor running on http://localhost:${port}`);
});
