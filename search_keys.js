import dotenv from 'dotenv';
import sqlite3 from 'sqlite3';
import process from 'process';

dotenv.config();

// ========================= CONFIG =========================
const DB_FILE = "api_keys.db";

// Tunables (bisa diubah via environment variable)
const PAGE_DELAY_SECONDS = parseInt(process.env.PAGE_DELAY_SECONDS || "6", 10);
const PROBE_DELAY_SECONDS = parseInt(process.env.PROBE_DELAY_SECONDS || "3", 10);
const REQUEST_TIMEOUT = parseInt(process.env.REQUEST_TIMEOUT_SECONDS || "15", 10);
const DEFAULT_BACKOFF = parseInt(process.env.DEFAULT_BACKOFF_SECONDS || "90", 10);
const MAX_BACKOFF = parseInt(process.env.MAX_BACKOFF_SECONDS || "1800", 10);
const MAX_DEPTH = parseInt(process.env.MAX_DEPTH || "7", 10);
const MAX_PAGES = parseInt(process.env.MAX_PAGES || "15", 10);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Global probe cache
const probeCache = new Map();

function initDatabase(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, (err) => {
      if (err) return reject(err);
      db.serialize(() => {
        db.run(`
          CREATE TABLE IF NOT EXISTS results (
            id INTEGER PRIMARY KEY,
            search_query TEXT,
            repository TEXT,
            file_path TEXT,
            file_url TEXT,
            matched_line TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(repository, file_path)
          )
        `);
        db.run(`
          CREATE TABLE IF NOT EXISTS search_progress (
            query TEXT PRIMARY KEY,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
          )
        `, (err) => {
          if (err) return reject(err);
          resolve(db);
        });
      });
    });
  });
}

function insertResult(db, result) {
  return new Promise((resolve, reject) => {
    db.run(`
      INSERT OR IGNORE INTO results 
      (search_query, repository, file_path, file_url, matched_line)
      VALUES (?, ?, ?, ?, ?)
    `, [
      result.search_query,
      result.repository,
      result.file_path,
      result.file_url,
      result.matched_line,
    ], function (err) {
      if (err) return reject(err);
      resolve(this.changes > 0);
    });
  });
}

function isQueryCompleted(db, query) {
  return new Promise((resolve, reject) => {
    db.get(`
      SELECT 1 FROM search_progress WHERE query = ?
    `, [query], (err, row) => {
      if (err) return reject(err);
      resolve(!!row);
    });
  });
}

function markQueryCompleted(db, query) {
  return new Promise((resolve, reject) => {
    db.run(`
      INSERT OR REPLACE INTO search_progress (query) VALUES (?)
    `, [query], (err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

function loadGithubTokens() {
  const raw = process.env.GITHUB_TOKENS || process.env.GITHUB_TOKEN || "";
  if (!raw.trim()) {
    return [];
  }
  return raw.split(",").map(t => t.trim()).filter(Boolean);
}

class TokenManager {
  constructor(tokens) {
    this.tokens = tokens;
    this.cooldown = new Map();
    this.rrIdx = 0;
  }

  async getToken() {
    if (!this.tokens.length) {
      throw new Error("No GitHub tokens configured!");
    }

    while (true) {
      const now = Date.now();
      for (let i = 0; i < this.tokens.length; i++) {
        const token = this.tokens[this.rrIdx % this.tokens.length];
        this.rrIdx++;
        const until = this.cooldown.get(token) || 0;
        if (until <= now) {
          return token;
        }
      }

      // All tokens cooling down
      const earliest = Math.min(...Array.from(this.cooldown.values()));
      const sleepTimeMs = Math.max(1000, earliest - now + 2000);
      console.log(`[TokenManager] All tokens cooling. Sleeping ${Math.ceil(sleepTimeMs / 1000)}s...`);
      await sleep(sleepTimeMs);
    }
  }

  markCooldown(token, resetEpochMs = null) {
    const now = Date.now();
    const until = resetEpochMs && resetEpochMs > now ? resetEpochMs : now + DEFAULT_BACKOFF * 1000;
    this.cooldown.set(token, until);
    console.log(`[TokenManager] Token cooldown until ~${Math.ceil((until - now) / 1000)}s`);
  }
}

// ========================= QUERY BUILDER =========================
const CHARSET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

function buildAllQueries() {
  const queries = [];

  // OpenAI
  for (const v of ["OPENAI_API_KEY", "OPENAI_KEY"]) {
    queries.push(`${v}=sk-`);
    queries.push(`${v}=sk-proj-`);
  }

  // Anthropic
  for (const v of ["ANTHROPIC_API_KEY", "CLAUDE_API_KEY"]) {
    queries.push(`${v}=sk-ant-`);
  }

  // Google
  for (const v of ["GOOGLE_API_KEY", "GEMINI_API_KEY"]) {
    queries.push(`${v}=AIzaSy`);
  }

  // Groq / Grok / xAI
  for (const v of ["GROQ_API_KEY", "GROK_API_KEY", "XAI_API_KEY"]) {
    queries.push(`${v}=gsk_`);
  }

  // Mistral (no strong prefix)
  for (const v of ["MISTRAL_API_KEY", "MISTRAL_KEY"]) {
    for (const ch of CHARSET.slice(0, 15)) { // limit initial
      queries.push(`${v}=${ch}`);
    }
  }

  // Together AI
  for (const v of ["TOGETHER_API_KEY", "TOGETHER_KEY", "TOGETHERAI_API_KEY"]) {
    queries.push(`${v}=tog_`);
    queries.push(`${v}=together_`);
  }

  // Cohere
  for (const v of ["COHERE_API_KEY", "COHERE_KEY", "CO_API_KEY"]) {
    queries.push(`${v}=co_`);
  }

  // Replicate
  for (const v of ["REPLICATE_API_TOKEN", "REPLICATE_API_KEY", "REPLICATE_TOKEN"]) {
    queries.push(`${v}=r8_`);
  }

  // HuggingFace
  for (const v of ["HUGGINGFACE_API_KEY", "HF_TOKEN", "HF_API_KEY", "HUGGINGFACE_TOKEN"]) {
    queries.push(`${v}=hf_`);
  }

  // Fireworks AI
  for (const v of ["FIREWORKS_API_KEY", "FIREWORKS_KEY"]) {
    queries.push(`${v}=fw_`);
  }

  return queries;
}

// ========================= CORE SEARCH =========================
async function probeTotalCount(tokenManager, query) {
  const cached = probeCache.get(query);
  if (cached) {
    const { total, ts } = cached;
    if (Date.now() - ts < 600 * 1000) { // 10 menit cache
      return total;
    }
  }

  const token = await tokenManager.getToken();
  const url = `https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=1`;

  try {
    const res = await fetch(url, {
      headers: {
        "Authorization": `token ${token}`,
        "Accept": "application/vnd.github.v3.text-match+json",
        "User-Agent": "api-key-hunter/2.0"
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT * 1000)
    });

    if (res.status === 200) {
      const data = await res.json();
      const total = data.total_count ?? 0;
      probeCache.set(query, { total, ts: Date.now() });
      return total;
    } else if (res.status === 403) {
      const remaining = res.headers.get("X-RateLimit-Remaining");
      const reset = res.headers.get("X-RateLimit-Reset");
      if (remaining && parseInt(remaining, 10) === 0 && reset) {
        tokenManager.markCooldown(token, parseInt(reset, 10) * 1000);
      } else {
        tokenManager.markCooldown(token);
      }
      return null;
    } else {
      const text = await res.text();
      console.log(`Probe error ${res.status}: ${text.slice(0, 200)}`);
      return null;
    }
  } catch (err) {
    console.log(`Probe exception: ${err.message}`);
    return null;
  }
}

async function githubSearch(db, tokenManager, query, depth = 0) {
  if (depth > MAX_DEPTH) {
    return 0;
  }

  let newItems = 0;
  let page = 1;
  const baseUrl = `https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=50`;

  while (page <= MAX_PAGES) {
    const token = await tokenManager.getToken();
    const url = `${baseUrl}&page=${page}`;

    try {
      const res = await fetch(url, {
        headers: {
          "Authorization": `token ${token}`,
          "Accept": "application/vnd.github.v3.text-match+json",
          "User-Agent": "api-key-hunter/2.0"
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT * 1000)
      });

      if (res.status === 403) {
        const remaining = res.headers.get("X-RateLimit-Remaining");
        const reset = res.headers.get("X-RateLimit-Reset");
        if (remaining && parseInt(remaining, 10) === 0 && reset) {
          tokenManager.markCooldown(token, parseInt(reset, 10) * 1000);
        } else {
          tokenManager.markCooldown(token);
        }
        break;
      }

      if (res.status !== 200) {
        const text = await res.text();
        console.log(`Error ${res.status} on page ${page}: ${text.slice(0, 200)}`);
        break;
      }

      const data = await res.json();
      const items = data.items || [];

      for (const item of items) {
        const path = item.path;
        if (path && 
          (path.toLowerCase().endsWith('.md') 
          || path.toLowerCase().endsWith('.txt') 
          || path.toLowerCase().endsWith('.sh')
          || path.toLowerCase().endsWith('.example')
        )) {
          continue;
        }

        const textMatches = item.text_matches || [];
        const matched = textMatches[0]?.fragment || null;

        // Check if the matched line has potential keys matching any of our regex patterns
        let isPotential = false;
        if (matched) {
          const matchedTrimmed = matched.trim();
          // We define local validation patterns derived from validate_keys.js to avoid cross-import database-lock complexity
          const allPatterns = [
            /(sk-proj-[A-Za-z0-9_-]{48,})/g,
            /(sk-[A-Za-z0-9]{48,})/g,
            /(sk-ant-api03-[A-Za-z0-9_-]{95})/g,
            /(sk-ant-[A-Za-z0-9_-]{44})/g,
            /(AIza[0-9A-Za-z_-]{35})/g,
            /(gsk_[A-Za-z0-9]{48,})/g,
            /(xai-[A-Za-z0-9]{64,})/g,
            /(sk-or-v1-[a-f0-9]{64})/g,
            /\b([A-Za-z0-9]{32,})\b/g,
            /(sk-[a-f0-9]{32})/g,
            /(tog_[A-Za-z0-9]{40,})/g,
            /(together_[A-Za-z0-9]{40,})/g,
            /(co_[A-Za-z0-9]{40,})/g,
            /(r8_[A-Za-z0-9]{40})/g,
            /(hf_[A-Za-z0-9]{34,})/g,
            /(fw_[A-Za-z0-9]{40,})/g
          ];

          for (const pattern of allPatterns) {
            pattern.lastIndex = 0;
            const matches = matchedTrimmed.matchAll(pattern);
            for (const match of matches) {
              const key = match[1] || match[0];
              if (key && key.length >= 20) {
                isPotential = true;
                break;
              }
            }
            if (isPotential) break;
          }
        }

        if (!isPotential) {
          continue;
        }

        const repo = item.repository.full_name;
        const htmlUrl = item.html_url;

        const result = {
          search_query: query,
          repository: repo,
          file_path: path,
          file_url: htmlUrl,
          matched_line: matched ? matched.trim() : null,
        };

        const inserted = await insertResult(db, result);
        if (inserted) {
          newItems++;
        }
      }

      if (items.length < 50) {
        break;
      }

      page++;
      await sleep(PAGE_DELAY_SECONDS * 1000);

    } catch (err) {
      console.log(`Request failed: ${err.message}`);
      tokenManager.markCooldown(token);
      break;
    }
  }

  return newItems;
}

async function adaptiveSearch(db, tokenManager, query, depth = 0) {
  const indent = "  ".repeat(depth);

  if (await isQueryCompleted(db, query)) {
    console.log(`${indent}→ Skipping already completed query: ${query} (depth ${depth})`);
    return 0;
  }

  console.log(`${indent}→ Searching: ${query} (depth ${depth})`);

  const total = await probeTotalCount(tokenManager, query);

  if (total === null) {
    // Probe failed -> fallback normal search
    const found = await githubSearch(db, tokenManager, query, depth);
    await markQueryCompleted(db, query);
    return found;
  }

  const found = await githubSearch(db, tokenManager, query, depth);

  if (total < 1000 || depth >= MAX_DEPTH) {
    await markQueryCompleted(db, query);
    return found;
  }

  console.log(`${indent}  ↳ ${total} results → branching...`);
  let extra = 0;

  const eqIdx = query.indexOf("=");
  let varName = query;
  let prefix = "";
  if (eqIdx !== -1) {
    varName = query.slice(0, eqIdx);
    prefix = query.slice(eqIdx + 1);
  }

  for (const ch of CHARSET) {
    const newQuery = `${varName}=${prefix}${ch}`;
    extra += await adaptiveSearch(db, tokenManager, newQuery, depth + 1);
  }

  await markQueryCompleted(db, query);
  return found + extra;
}

// ========================= MAIN =========================
async function main() {
  const tokens = loadGithubTokens();
  if (!tokens.length) {
    console.log("❌ No GITHUB_TOKENS found in environment!");
    process.exit(1);
  }

  console.log(`Loaded ${tokens.length} GitHub tokens`);

  let db;
  try {
    db = await initDatabase(DB_FILE);
  } catch (err) {
    console.error(`Failed to initialize database: ${err.message}`);
    process.exit(1);
  }

  const tokenManager = new TokenManager(tokens);
  const queries = buildAllQueries();

  let totalNew = 0;

  // Setup graceful shutdown
  let isInterrupted = false;
  process.on('SIGINT', () => {
    console.log("\n⚠️ Interrupted by user");
    isInterrupted = true;
  });

  try {
    for (const q of queries) {
      if (isInterrupted) break;
      const found = await adaptiveSearch(db, tokenManager, q);
      totalNew += found;
      console.log(`Finished ${q} → +${found} new | Total: ${totalNew}\n`);
    }
  } catch (err) {
    console.log(`Critical error: ${err.message}`);
  } finally {
    db.close((err) => {
      if (err) console.error(`Error closing db: ${err.message}`);
      console.log(`\n✅ Done. Total new items: ${totalNew} | Saved to ${DB_FILE}`);
    });
  }
}

main();
