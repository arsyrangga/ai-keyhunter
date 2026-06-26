import sqlite3 from 'sqlite3';
import process from 'process';
import { fileURLToPath } from 'url';
import { PROVIDER_CONFIGS, validateKey } from './validator.js';

const CANDIDATES_DB_PATH = "api_keys.db";
const VALID_DB_PATH = "valid_api_keys.db";

const MAX_CONCURRENT_REQUESTS = 25;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function initDatabaseValid(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, (err) => {
      if (err) return reject(err);
      db.run(`
        CREATE TABLE IF NOT EXISTS valid_keys (
          id INTEGER PRIMARY KEY,
          provider TEXT,
          api_key TEXT UNIQUE,
          status TEXT,
          validated_at TEXT
        )
      `, (err) => {
        if (err) return reject(err);
        resolve(db);
      });
    });
  });
}

function insertValidKey(db, provider, apiKey, status = "VALID") {
  return new Promise((resolve, reject) => {
    db.run(`
      INSERT OR IGNORE INTO valid_keys (provider, api_key, status, validated_at)
      VALUES (?, ?, ?, ?)
    `, [
      provider,
      apiKey,
      status,
      new Date().toISOString()
    ], function(err) {
      if (err) return reject(err);
      resolve(this.changes > 0);
    });
  });
}

function deleteCandidateFromDb(db, apiKey) {
  return new Promise((resolve, reject) => {
    db.run(`
      DELETE FROM results WHERE matched_line LIKE ?
    `, [`%${apiKey}%`], function(err) {
      if (err) return reject(err);
      resolve(this.changes);
    });
  });
}

function getCandidatesFromDb(dbPath, provider, prefixes) {
  return new Promise((resolve) => {
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) {
        console.log(`DB Connection Error for ${provider}: ${err.message}`);
        return resolve([]);
      }

      let sql;
      let params = [];
      if (prefixes && prefixes.length > 0) {
        const conditions = prefixes.map(() => "matched_line LIKE ?").join(" OR ");
        params = prefixes.map(p => `%${p}%`);
        sql = `SELECT matched_line FROM results WHERE ${conditions}`;
      } else {
        sql = `SELECT matched_line FROM results`;
      }

      db.all(sql, params, (err, rows) => {
        db.close();
        if (err) {
          console.log(`DB Select Error for ${provider}: ${err.message}`);
          return resolve([]);
        }
        const candidates = rows.map(r => r.matched_line).filter(Boolean);
        resolve(candidates);
      });
    });
  });
}

function extractApiKeys(line, patterns) {
  const found = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    const matches = line.matchAll(pattern);
    for (const match of matches) {
      const key = match[1] || match[0];
      if (key && key.length >= 20) {
        found.push(key);
      }
    }
  }
  return found;
}



// Concurrency control helper
async function runWithConcurrency(tasks, limit, fn) {
  const results = [];
  const executing = new Set();

  for (const task of tasks) {
    const p = Promise.resolve().then(() => fn(task));
    results.push(p);
    executing.add(p);

    const clean = () => executing.delete(p);
    p.then(clean, clean);

    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }

  return Promise.all(results);
}

const progressData = {};

async function updateProgress(db, provider, status, key) {
  const p = progressData[provider];
  if (status === "VALID" || status === "QUOTA_OK") {
    await insertValidKey(db, provider, key, status);
    p.valid += 1;
  }
  p.checked += 1;

  const providerStr = provider.toUpperCase().padEnd(12);
  const checkedStr = String(p.checked).padStart(4);
  const totalStr = String(p.total).padEnd(4);
  const validStr = String(p.valid).padStart(3);

  process.stdout.write(`\r${providerStr} | ${checkedStr}/${totalStr} | Valid: ${validStr}`);
}

async function main() {
  let con;
  try {
    con = await initDatabaseValid(VALID_DB_PATH);
  } catch (err) {
    console.error(`Failed to initialize valid DB: ${err.message}`);
    process.exit(1);
  }

  let candidatesDb;
  try {
    candidatesDb = await new Promise((resolve, reject) => {
      const db = new sqlite3.Database(CANDIDATES_DB_PATH, sqlite3.OPEN_READWRITE, (err) => {
        if (err) return reject(err);
        resolve(db);
      });
    });
  } catch (err) {
    console.error(`Failed to open candidates DB for writing: ${err.message}`);
    con.close();
    process.exit(1);
  }

  const allTasks = [];

  // Extract all candidates first
  for (const [provider, cfg] of Object.entries(PROVIDER_CONFIGS)) {
    console.log(`\nExtracting candidates for ${provider.toUpperCase()}...`);
    const lines = await getCandidatesFromDb(CANDIDATES_DB_PATH, provider, cfg.prefixes);

    const keys = new Set();
    for (const line of lines) {
      const extracted = extractApiKeys(line, cfg.patterns);
      for (const k of extracted) {
        keys.add(k);
      }
    }

    progressData[provider] = { total: keys.size, checked: 0, valid: 0 };
    console.log(`→ Found ${keys.size} potential ${provider} keys`);

    for (const key of keys) {
      allTasks.push({ provider, key });
    }
  }

  console.log("\nStarting async validation...\n");

  await runWithConcurrency(allTasks, MAX_CONCURRENT_REQUESTS, async ({ provider, key }) => {
    const [status, msg] = await validateKey(provider, key);
    await updateProgress(con, provider, status, key);
    try {
      await deleteCandidateFromDb(candidatesDb, key);
    } catch (err) {
      console.error(`\nFailed to delete ${key} from candidates DB: ${err.message}`);
    }
  });

  console.log("\n\n✅ Validation selesai!");
  for (const [p, data] of Object.entries(progressData)) {
    console.log(`${p.toUpperCase().padEnd(12)} → ${data.valid} VALID out of ${data.total}`);
  }

  candidatesDb.close();
  con.close();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
