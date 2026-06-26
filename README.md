# 🔍 Gen API Key Hunt

> **⚠️ DISCLAIMER: FOR EDUCATION PURPOSE ONLY**
>
> This project was created **solely for educational purposes and cybersecurity research**. The author is **not responsible** for any misuse, damages, or legal consequences arising from the use of this tool outside of an educational context. Use responsibly and only in environments where you have explicit permission to do so.

---

## 📖 Description

**Gen API Key Hunt** is a Node.js-based security research tool that simulates techniques for searching and validating API keys that may be publicly exposed in GitHub repositories. This project aims to help security researchers and developers understand:

- How API keys can leak into public repositories
- How to detect API key patterns from various AI providers
- The importance of securing credentials and secrets

This project comes with a **web dashboard** to visualize search and validation results in real-time.

---

## 🎯 Features

- 🔎 **GitHub Code Search** — Searches for API key candidates in public repositories using the GitHub API
- ✅ **Multi-Provider Validator** — Validates API keys from multiple AI providers concurrently
- 📊 **Web Dashboard** — Visual interface to monitor progress, statistics, and validation results
- 🗃️ **SQLite Storage** — Stores candidates and validation results locally
- ⚙️ **Background Process** — Search and validation processes run in the background without blocking

---

## 🤖 Supported Providers

| Provider | Prefix | Pattern Example |
|---|---|---|
| **OpenAI** | `sk-` / `sk-proj-` | `sk-proj-...` |
| **Anthropic** | `sk-ant-` | `sk-ant-api03-...` |
| **Google (Gemini)** | `AIzaSy` | `AIza...` |
| **Groq** | `gsk_` | `gsk_...` |
| **xAI (Grok)** | `xai-` | `xai-...` |
| **OpenRouter** | `sk-or-v1-` | `sk-or-v1-...` |
| **Mistral** | *(generic)* | 32+ char alphanumeric |
| **DeepSeek** | `sk-` | `sk-[a-f0-9]{32}` |

---

## 🛠️ Tech Stack

- **Runtime**: Node.js (ESM)
- **Web Server**: Express.js
- **Database**: SQLite3
- **Config**: dotenv

---

## 📦 Installation

### Prerequisites
- Node.js >= 18
- GitHub Personal Access Token (for GitHub API search)

### Clone & Install

```bash
git clone https://github.com/<username>/gen-api-key-hunt.git
cd gen-api-key-hunt
npm install
```

### Environment Configuration

Copy the `.env_example` file to `.env` and fill in your GitHub token(s):

```bash
cp .env_example .env
```

Edit the `.env` file:

```env
GITHUB_TOKENS=ghp_TOKEN1,ghp_TOKEN2,ghp_TOKEN3
```

> **Note**: Use multiple tokens to avoid GitHub API rate limiting.

---

## 🚀 Usage

### 1. Run the Web Dashboard

```bash
npm start
```

Open your browser and navigate to: `http://localhost:3000`

### 2. Run Search Directly (CLI)

```bash
npm run search
```

### 3. Run Validation Directly (CLI)

```bash
npm run validate
```

---

## 📊 Dashboard

The web dashboard provides:

- **Stats** — Total candidates found, number of valid keys, number of invalid keys
- **Candidates** — Table of all candidates with repository & file details
- **Validated Keys** — List of confirmed valid keys with their provider
- **Invalidated Keys** — List of expired/invalid keys
- **Controls** — Buttons to start/stop the search & validate processes

---

## ⚙️ Advanced Configuration

The following environment variables can be customized:

| Variable | Default | Description |
|---|---|---|
| `GITHUB_TOKENS` | *(required)* | Comma-separated GitHub tokens |
| `PAGE_DELAY_SECONDS` | `6` | Delay between search pages |
| `PROBE_DELAY_SECONDS` | `3` | Delay between probe requests |
| `REQUEST_TIMEOUT_SECONDS` | `15` | HTTP request timeout |
| `DEFAULT_BACKOFF_SECONDS` | `90` | Initial backoff on rate limit |
| `MAX_BACKOFF_SECONDS` | `1800` | Maximum backoff duration |
| `MAX_DEPTH` | `7` | Search depth per query |
| `MAX_PAGES` | `15` | Maximum pages per query |
| `PORT` | `3000` | Web server port |

---

## 📁 Project Structure

```
gen-api-key-hunt/
├── server.js          # Express web server & REST API
├── search_keys.js     # GitHub Code Search script
├── validate_keys.js   # API key candidate validation script
├── validator.js       # Per-provider validation config & logic
├── public/            # Frontend dashboard (HTML/CSS/JS)
├── api_keys.db        # Candidates database (auto-generated)
├── valid_api_keys.db  # Validation results database (auto-generated)
├── .env_example       # Configuration template
├── .env               # Local configuration (not committed)
└── package.json
```

---

## ⚠️ Legal & Ethics

> **IMPORTANT — Read before using:**

1. **For educational use only** — This tool was built to understand security threats related to exposed credentials, not for exploitation.
2. **Do not misuse others' API keys** — Using someone else's API key without permission is **illegal** and violates the provider's Terms of Service.
3. **User responsibility** — The author and contributors are **not responsible** for any damages, legal violations, or misuse resulting from the use of this tool.
4. **Responsible Disclosure** — If you discover a leaked key, report it to the owner so they can revoke and replace it.

---

## 🔒 Security Tips

If you accidentally expose your own API key:

1. **Immediately revoke** the key from your provider's dashboard
2. **Generate a new key**
3. **Never commit** your `.env` file to a repository (make sure it's in `.gitignore`)
4. Use tools like [git-secrets](https://github.com/awslabs/git-secrets) or [gitleaks](https://github.com/gitleaks/gitleaks) to prevent future leaks

---

## 📄 License

This project is released under the **MIT License** — for research and educational purposes only.

---

<p align="center">
  Made with ❤️ for cybersecurity education
</p>
