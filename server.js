/* eslint-disable no-console */
const path = require('path');
const express = require('express');
const { Client } = require('pg');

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

const port = process.env.PORT ? Number(process.env.PORT) : 7788;
app.listen(port, '127.0.0.1', () => {
  console.log(`DB Query Editor running on http://localhost:${port}`);
});
