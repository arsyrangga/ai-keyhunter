import express from 'express';
import sqlite3 from 'sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import { fork } from 'child_process';
import { validateKey } from './validator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

const CANDIDATES_DB_PATH = "api_keys.db";
const VALID_DB_PATH = "valid_api_keys.db";

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper to open DB
function getDb(dbPath, mode = sqlite3.OPEN_READONLY) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, mode, (err) => {
      if (err) return reject(err);
      resolve(db);
    });
  });
}

// Background process tracking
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

  let output = "";

  child.stdout.on('data', (data) => {
    output += data.toString();
  });

  child.stderr.on('data', (data) => {
    output += data.toString();
  });

  child.on('close', (code) => {
    console.log(`Background script ${scriptName} exited with code ${code}`);
    activeProcess = null;
    activeProcessName = null;
  });
}

// API Routes

// 1. Stats route
app.get('/api/stats', async (req, res) => {
  try {
    const candDb = await getDb(CANDIDATES_DB_PATH);
    const validDb = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);

    // Ensure valid_keys table exists
    await new Promise((resolve) => {
      validDb.run(`
        CREATE TABLE IF NOT EXISTS valid_keys (
          id INTEGER PRIMARY KEY,
          provider TEXT,
          api_key TEXT UNIQUE,
          status TEXT,
          validated_at TEXT
        )
      `, () => resolve());
    });

    const candidatesCount = await new Promise((resolve) => {
      candDb.get("SELECT COUNT(*) as count FROM results", (err, row) => {
        resolve(row ? row.count : 0);
      });
    });

    const validCount = await new Promise((resolve) => {
      validDb.get("SELECT COUNT(*) as count FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK')", (err, row) => {
        resolve(row ? row.count : 0);
      });
    });

    const invalidCount = await new Promise((resolve) => {
      validDb.get("SELECT COUNT(*) as count FROM valid_keys WHERE status NOT IN ('VALID', 'QUOTA_OK')", (err, row) => {
        resolve(row ? row.count : 0);
      });
    });

    const providersBreakdown = await new Promise((resolve) => {
      validDb.all("SELECT provider, COUNT(*) as count FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK') GROUP BY provider", (err, rows) => {
        resolve(rows || []);
      });
    });

    candDb.close();
    validDb.close();

    res.json({
      success: true,
      data: {
        candidates: candidatesCount,
        valid: validCount,
        invalid: invalidCount,
        breakdown: providersBreakdown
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

    const countQuery = `SELECT COUNT(*) as count FROM (${query})`;
    const countParams = [...params];

    query += " ORDER BY timestamp DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const total = await new Promise((resolve) => {
      db.get(countQuery, countParams, (err, row) => {
        resolve(row ? row.count : 0);
      });
    });

    const rows = await new Promise((resolve) => {
      db.all(query, params, (err, rows) => {
        resolve(rows || []);
      });
    });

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

// 3. Validated keys route (Filtered to VALID / QUOTA_OK)
app.get('/api/validated', async (req, res) => {
  try {
    const search = req.query.search || '';
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);

    // Ensure valid_keys table exists
    await new Promise((resolve) => {
      db.run(`
        CREATE TABLE IF NOT EXISTS valid_keys (
          id INTEGER PRIMARY KEY,
          provider TEXT,
          api_key TEXT UNIQUE,
          status TEXT,
          validated_at TEXT
        )
      `, () => resolve());
    });

    let query = "SELECT * FROM valid_keys WHERE status IN ('VALID', 'QUOTA_OK')";
    const params = [];

    if (search) {
      query += " AND (provider LIKE ? OR api_key LIKE ? OR status LIKE ?)";
      const wild = `%${search}%`;
      params.push(wild, wild, wild);
    }

    query += " ORDER BY validated_at DESC";

    const rows = await new Promise((resolve) => {
      db.all(query, params, (err, rows) => {
        resolve(rows || []);
      });
    });

    db.close();

    res.json({
      success: true,
      data: rows
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3b. Invalidated / Balance Influence keys route
app.get('/api/invalidated', async (req, res) => {
  try {
    const search = req.query.search || '';
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);

    // Ensure valid_keys table exists
    await new Promise((resolve) => {
      db.run(`
        CREATE TABLE IF NOT EXISTS valid_keys (
          id INTEGER PRIMARY KEY,
          provider TEXT,
          api_key TEXT UNIQUE,
          status TEXT,
          validated_at TEXT
        )
      `, () => resolve());
    });

    let query = "SELECT * FROM valid_keys WHERE status NOT IN ('VALID', 'QUOTA_OK')";
    const params = [];

    if (search) {
      query += " AND (provider LIKE ? OR api_key LIKE ? OR status LIKE ?)";
      const wild = `%${search}%`;
      params.push(wild, wild, wild);
    }

    query += " ORDER BY validated_at DESC";

    const rows = await new Promise((resolve) => {
      db.all(query, params, (err, rows) => {
        resolve(rows || []);
      });
    });

    db.close();

    res.json({
      success: true,
      data: rows
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3c. Revalidate single key route
app.post('/api/revalidate', async (req, res) => {
  const { id } = req.body;
  if (!id) {
    return res.status(400).json({ success: false, error: "Missing key ID" });
  }

  try {
    const db = await getDb(VALID_DB_PATH, sqlite3.OPEN_READWRITE);

    const keyInfo = await new Promise((resolve, reject) => {
      db.get("SELECT * FROM valid_keys WHERE id = ?", [id], (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });

    if (!keyInfo) {
      db.close();
      return res.status(404).json({ success: false, error: "Key not found" });
    }

    const [status, msg] = await validateKey(keyInfo.provider, keyInfo.api_key);

    await new Promise((resolve, reject) => {
      db.run(
        "UPDATE valid_keys SET status = ?, validated_at = ? WHERE id = ?",
        [status, new Date().toISOString(), id],
        (err) => {
          if (err) return reject(err);
          resolve();
        }
      );
    });

    db.close();

    res.json({
      success: true,
      data: {
        id,
        provider: keyInfo.provider,
        api_key: keyInfo.api_key,
        status,
        message: msg
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3d. Revalidate all keys route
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

    const keys = await new Promise((resolve, reject) => {
      db.all(query, (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      });
    });

    if (keys.length === 0) {
      db.close();
      return res.json({ success: true, message: `No keys to revalidate in ${type} list.`, updatedCount: 0 });
    }

    const CONCURRENCY = 10;
    const results = [];

    const validateAndUpdate = async (keyInfo) => {
      try {
        const [status, msg] = await validateKey(keyInfo.provider, keyInfo.api_key);
        await new Promise((resolve, reject) => {
          db.run(
            "UPDATE valid_keys SET status = ?, validated_at = ? WHERE id = ?",
            [status, new Date().toISOString(), keyInfo.id],
            (err) => {
              if (err) return reject(err);
              resolve();
            }
          );
        });
        results.push({ id: keyInfo.id, status });
      } catch (err) {
        console.error(`Error revalidating key ${keyInfo.id}:`, err);
      }
    };

    // Concurrency pool execution
    let index = 0;
    async function worker() {
      while (index < keys.length) {
        const keyInfo = keys[index++];
        if (keyInfo) {
          await validateAndUpdate(keyInfo);
        }
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(CONCURRENCY, keys.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    db.close();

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

// 4. Action triggers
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

app.listen(PORT, () => {
  console.log(`Dashboard backend running on http://localhost:${PORT}`);
});
