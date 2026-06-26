import express from 'express';
import sqlite3 from 'sqlite3';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import { fork } from 'child_process';
import { WebSocketServer } from 'ws';
import { validateKey } from './validator.js';
import { PROVIDER_ICONS } from './validator.js';
import { apiLimiter, actionLimiter } from './middleware/rateLimiter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;

const CANDIDATES_DB_PATH = "api_keys.db";
const VALID_DB_PATH = "valid_api_keys.db";

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Rate limiting
app.use('/api/', apiLimiter);
app.use('/api/action/', actionLimiter);

// ========================= WebSocket =========================
const wss = new WebSocketServer({ server });

function broadcastLog(message, type = 'info') {
  const payload = JSON.stringify({
    event: 'log',
    type,
    message,
    timestamp: new Date().toISOString()
  });
  wss.clients.forEach(client => {
    if (client.readyState === 1) { // WebSocket.OPEN
      client.send(payload);
    }
  });
}

function broadcastEvent(event, data) {
  const payload = JSON.stringify({ event, ...data, timestamp: new Date().toISOString() });
  wss.clients.forEach(client => {
    if (client.readyState === 1) {
      client.send(payload);
    }
  });
}

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({
    event: 'connected',
    message: 'WebSocket connected to KeyHunter',
    timestamp: new Date().toISOString()
  }));
});

// ========================= DB Helpers =========================
function getDb(dbPath, mode = sqlite3.OPEN_READONLY) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, mode, (err) => {
      if (err) return reject(err);
      resolve(db);
    });
  });
}

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      if (err) return reject(err);
      resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

async function ensureValidKeysTable(db) {
  await dbRun(db, `
    CREATE TABLE IF NOT EXISTS valid_keys (
      id INTEGER PRIMARY KEY,
      provider TEXT,
      api_key TEXT UNIQUE,
      status TEXT,
      validated_at TEXT
    )
  `);
}

// ========================= Background Process =========================
let activeProcess = null;
let activeProcessName = null;

function runBackgroundScript(scriptName) {
  if (activeProcess) {
    throw new Error(`Another process (${activeProcessName}) is already running.`);
  }

  const child = fork(path.join(__dirname, scriptName), [], {
    stdio: 'pipe'
  });

  activeProcess = child;
  activeProcessName = scriptName;

  broadcastEvent('process_start', { process: scriptName });
  broadcastLog(`🚀 Started background process: ${scriptName}`, 'success');

  child.stdout.on('data', (data) => {
    const lines = data.toString().split('\n').filter(Boolean);
    lines.forEach(line => {
      broadcastLog(line.trim(), 'info');
    });
  });

  child.stderr.on('data', (data) => {
    const lines = data.toString().split('\n').filter(Boolean);
    lines.forEach(line => {
      broadcastLog(line.trim(), 'error');
    });
  });

  child.on('close', (code) => {
    console.log(`Background script ${scriptName} exited with code ${code}`);
    broadcastLog(`✅ Process ${scriptName} finished (exit code: ${code})`, code === 0 ? 'success' : 'error');
    broadcastEvent('process_stop', { process: scriptName, code });
    activeProcess = null;
    activeProcessName = null;
  });
}

// ========================= API Routes =========================

// 1. Stats route
app.get('/api/stats', async (req, res) => {
  try {
    const candDb = await getDb(CANDIDATES_DB_PATH);
    const validDb = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
    await ensureValidKeysTable(validDb);

    const candidatesRow = await dbGet(candDb, "SELECT COUNT(*) as count FROM results");
    const candidatesCount = candidatesRow ? candidatesRow.count : 0;

    const validRow = await dbGet(validDb, "SELECT COUNT(*) as count FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK')");
    const validCount = validRow ? validRow.count : 0;

    const invalidRow = await dbGet(validDb, "SELECT COUNT(*) as count FROM valid_keys WHERE status NOT IN ('VALID', 'QUOTA_OK')");
    const invalidCount = invalidRow ? invalidRow.count : 0;

    const breakdown = await dbAll(validDb, "SELECT provider, COUNT(*) as count FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK') GROUP BY provider");

    // Enrich breakdown with icons
    const enrichedBreakdown = breakdown.map(item => ({
      ...item,
      icon: PROVIDER_ICONS[item.provider]?.emoji || '🔑',
      color: PROVIDER_ICONS[item.provider]?.color || '#6b7280'
    }));

    // Status distribution for chart
    const statusDist = await dbAll(validDb, "SELECT status, COUNT(*) as count FROM valid_keys GROUP BY status");

    candDb.close();
    validDb.close();

    res.json({
      success: true,
      data: {
        candidates: candidatesCount,
        valid: validCount,
        invalid: invalidCount,
        breakdown: enrichedBreakdown,
        statusDistribution: statusDist
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Candidates route with search + pagination
app.get('/api/candidates', async (req, res) => {
  try {
    const search = req.query.search || '';
    const page = parseInt(req.query.page || '1', 10);
    const limit = parseInt(req.query.limit || '20', 10);
    const offset = (page - 1) * limit;

    const db = await getDb(CANDIDATES_DB_PATH);

    let query = "SELECT * FROM results WHERE 1=1";
    const params = [];

    if (search) {
      query += " AND (search_query LIKE ? OR repository LIKE ? OR file_path LIKE ? OR matched_line LIKE ?)";
      const wild = `%${search}%`;
      params.push(wild, wild, wild, wild);
    }

    const countRow = await dbGet(db, `SELECT COUNT(*) as count FROM (${query})`, [...params]);
    const total = countRow ? countRow.count : 0;

    query += " ORDER BY timestamp DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = await dbAll(db, query, params);
    db.close();

    res.json({
      success: true,
      data: {
        items: rows,
        pagination: {
          total,
          page,
          limit,
          pages: Math.ceil(total / limit)
        }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Validated keys route
app.get('/api/validated', async (req, res) => {
  try {
    const search = req.query.search || '';
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
    await ensureValidKeysTable(db);

    let query = "SELECT * FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK')";
    const params = [];

    if (search) {
      query += " AND (provider LIKE ? OR api_key LIKE ? OR status LIKE ?)";
      const wild = `%${search}%`;
      params.push(wild, wild, wild);
    }

    query += " ORDER BY validated_at DESC";
    const rows = await dbAll(db, query, params);
    db.close();

    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3b. Invalidated keys route
app.get('/api/invalidated', async (req, res) => {
  try {
    const search = req.query.search || '';
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
    await ensureValidKeysTable(db);

    let query = "SELECT * FROM valid_keys WHERE status NOT IN ('VALID', 'QUOTA_OK')";
    const params = [];

    if (search) {
      query += " AND (provider LIKE ? OR api_key LIKE ? OR status LIKE ?)";
      const wild = `%${search}%`;
      params.push(wild, wild, wild);
    }

    query += " ORDER BY validated_at DESC";
    const rows = await dbAll(db, query, params);
    db.close();

    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3c. Revalidate single key
app.post('/api/revalidate', async (req, res) => {
  const { id } = req.body;
  if (!id) {
    return res.status(400).json({ success: false, error: "Missing key ID" });
  }

  try {
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE);
    const keyInfo = await dbGet(db, "SELECT * FROM valid_keys WHERE id = ?", [id]);

    if (!keyInfo) {
      db.close();
      return res.status(404).json({ success: false, error: "Key not found" });
    }

    const [status, msg] = await validateKey(keyInfo.provider, keyInfo.api_key);

    await dbRun(db, "UPDATE valid_keys SET status = ?, validated_at = ? WHERE id = ?",
      [status, new Date().toISOString(), id]);

    db.close();

    broadcastLog(`🔄 Revalidated ${keyInfo.provider} key #${id}: ${status}`, status === 'VALID' ? 'success' : 'warning');

    res.json({
      success: true,
      data: { id, provider: keyInfo.provider, api_key: keyInfo.api_key, status, message: msg }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3d. Revalidate all keys
app.post('/api/revalidate-all', async (req, res) => {
  const { type } = req.body;
  if (type !== 'valid' && type !== 'invalid') {
    return res.status(400).json({ success: false, error: "Invalid type. Must be 'valid' or 'invalid'" });
  }

  try {
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE);

    let query = "SELECT * FROM valid_keys WHERE status NOT IN ('VALID', 'QUOTA_OK')";
    if (type === 'valid') {
      query = "SELECT * FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK')";
    }

    const keys = await dbAll(db, query);

    if (keys.length === 0) {
      db.close();
      return res.json({ success: true, message: `No keys to revalidate in ${type} list.`, updatedCount: 0 });
    }

    broadcastLog(`🔄 Starting bulk revalidation of ${keys.length} ${type} keys...`, 'info');

    const CONCURRENCY = 10;
    const results = [];

    const validateAndUpdate = async (keyInfo) => {
      try {
        const [status, msg] = await validateKey(keyInfo.provider, keyInfo.api_key);
        await dbRun(db, "UPDATE valid_keys SET status = ?, validated_at = ? WHERE id = ?",
          [status, new Date().toISOString(), keyInfo.id]);
        results.push({ id: keyInfo.id, status });
      } catch (err) {
        console.error(`Error revalidating key ${keyInfo.id}:`, err);
      }
    };

    // Fixed concurrency pool - use array indexing instead of shared mutable index
    const chunks = [];
    for (let i = 0; i < keys.length; i += CONCURRENCY) {
      chunks.push(keys.slice(i, i + CONCURRENCY));
    }
    for (const chunk of chunks) {
      await Promise.all(chunk.map(keyInfo => validateAndUpdate(keyInfo)));
    }

    db.close();

    broadcastLog(`✅ Bulk revalidation complete: ${keys.length} keys processed`, 'success');

    res.json({
      success: true,
      message: `Revalidated ${keys.length} keys.`,
      updatedCount: keys.length,
      results
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Delete key
app.delete('/api/keys/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE);
    const keyInfo = await dbGet(db, "SELECT * FROM valid_keys WHERE id = ?", [id]);

    if (!keyInfo) {
      db.close();
      return res.status(404).json({ success: false, error: "Key not found" });
    }

    await dbRun(db, "DELETE FROM valid_keys WHERE id = ?", [id]);
    db.close();

    broadcastLog(`🗑️ Deleted ${keyInfo.provider} key #${id}`, 'warning');

    res.json({ success: true, message: `Key #${id} deleted successfully.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Export endpoints
app.get('/api/export/validated', async (req, res) => {
  const format = req.query.format || 'json';
  try {
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
    await ensureValidKeysTable(db);

    const rows = await dbAll(db, "SELECT * FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK') ORDER BY validated_at DESC");
    db.close();

    if (format === 'csv') {
      const header = 'id,provider,api_key,status,validated_at\n';
      const csvRows = rows.map(r => `${r.id},"${r.provider}","${r.api_key}","${r.status}","${r.validated_at}"`).join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="valid_keys.csv"');
      res.send(header + csvRows);
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', 'attachment; filename="valid_keys.json"');
      res.json(rows);
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/export/candidates', async (req, res) => {
  const format = req.query.format || 'json';
  try {
    const db = await getDb(CANDIDATES_DB_PATH);
    const rows = await dbAll(db, "SELECT * FROM results ORDER BY timestamp DESC");
    db.close();

    if (format === 'csv') {
      const header = 'id,search_query,repository,file_path,file_url,matched_line,timestamp\n';
      const csvRows = rows.map(r =>
        `${r.id},"${r.search_query}","${r.repository}","${r.file_path}","${r.file_url}","${(r.matched_line || '').replace(/"/g, '""')}","${r.timestamp}"`
      ).join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="candidates.csv"');
      res.send(header + csvRows);
    } else {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', 'attachment; filename="candidates.json"');
      res.json(rows);
    }
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Provider icons endpoint
app.get('/api/providers', (req, res) => {
  res.json({ success: true, data: PROVIDER_ICONS });
});

// 7. Action triggers
app.post('/api/action/search', (req, res) => {
  try {
    runBackgroundScript('search_keys.js');
    res.json({ success: true, message: "GitHub Search initiated in background." });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/action/validate', (req, res) => {
  try {
    runBackgroundScript('validate_keys.js');
    res.json({ success: true, message: "Verification process initiated in background." });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/action/stop', (req, res) => {
  if (activeProcess) {
    activeProcess.kill('SIGINT');
    res.json({ success: true, message: `Terminated ${activeProcessName} background run.` });
  } else {
    res.status(400).json({ success: false, error: "No background process is currently active." });
  }
});

app.get('/api/action/status', (req, res) => {
  res.json({
    success: true,
    running: !!activeProcess,
    process: activeProcessName
  });
});

// Start with HTTP server (needed for WebSocket)
server.listen(PORT, () => {
  console.log(`🚀 KeyHunter Dashboard running on http://localhost:${PORT}`);
  console.log(`📡 WebSocket server active on ws://localhost:${PORT}`);
});
