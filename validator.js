const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const MAX_RETRIES = 3;
export const INITIAL_BACKOFF_DELAY = 1.5;

export const PROVIDER_CONFIGS = {
  openai: {
    prefixes: ["sk-"],
    patterns: [/(sk-proj-[A-Za-z0-9_-]{48,})/g, /(sk-[A-Za-z0-9]{48,})/g],
    validation: {
      url: "https://api.openai.com/v1/chat/completions",
      method: "POST",
      auth_header: "Authorization",
      auth_scheme: "Bearer {}",
      extra_headers: { 'Content-Type': 'application/json' },
      body: { "model": "gpt-4o-mini", "max_tokens": 1, "messages": [{ "role": "user", "content": "hi" }] }
    }
  },
  anthropic: {
    prefixes: ["sk-ant-"],
    patterns: [/(sk-ant-api03-[A-Za-z0-9_-]{95})/g, /(sk-ant-[A-Za-z0-9_-]{44})/g],
    validation: {
      url: "https://api.anthropic.com/v1/messages",
      method: "POST",
      auth_header: "x-api-key",
      auth_scheme: "{}",
      extra_headers: { 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: { "model": "claude-3-5-haiku-20241022", "max_tokens": 1, "messages": [{ "role": "user", "content": "test" }] }
    }
  },
  google: {
    prefixes: ["AIzaSy"],
    patterns: [/(AIza[0-9A-Za-z_-]{35})/g],
    validation: {
      url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent",
      method: "POST",
      auth_method: "key_param",
      extra_headers: { 'Content-Type': 'application/json' },
      body: { "contents": [{ "parts": [{ "text": "hi" }] }] }
    }
  },
  groq: {
    prefixes: ["gsk_"],
    patterns: [/(gsk_[A-Za-z0-9]{48,})/g],
    validation: {
      url: "https://api.groq.com/openai/v1/chat/completions",
      method: "POST",
      auth_header: "Authorization",
      auth_scheme: "Bearer {}",
      extra_headers: { 'Content-Type': 'application/json' },
      body: { "model": "llama3-8b-8192", "max_tokens": 1, "messages": [{ "role": "user", "content": "hi" }] }
    }
  },
  xai: {
    prefixes: ["xai-"],
    patterns: [/(xai-[A-Za-z0-9]{64,})/g],
    validation: {
      url: "https://api.x.ai/v1/chat/completions",
      method: "POST",
      auth_header: "Authorization",
      auth_scheme: "Bearer {}",
      extra_headers: { 'Content-Type': 'application/json' },
      body: { "model": "grok-2-1212", "max_tokens": 1, "messages": [{ "role": "user", "content": "hi" }] }
    }
  },
  openrouter: {
    prefixes: ["sk-or-v1-"],
    patterns: [/(sk-or-v1-[a-f0-9]{64})/g],
    validation: {
      url: "https://openrouter.ai/api/v1/chat/completions",
      method: "POST",
      auth_header: "Authorization",
      auth_scheme: "Bearer {}",
      extra_headers: { 'Content-Type': 'application/json' },
      body: { "model": "openrouter/auto", "max_tokens": 1, "messages": [{ "role": "user", "content": "hi" }] }
    }
  },
  mistral: {
    prefixes: [],
    patterns: [/\b([A-Za-z0-9]{32,})\b/g],
    validation: {
      url: "https://api.mistral.ai/v1/chat/completions",
      method: "POST",
      auth_header: "Authorization",
      auth_scheme: "Bearer {}",
      extra_headers: { 'Content-Type': 'application/json' },
      body: { "model": "open-mistral-7b", "max_tokens": 1, "messages": [{ "role": "user", "content": "hi" }] }
    }
  },
  deepseek: {
    prefixes: ["sk-"],
    patterns: [/(sk-[a-f0-9]{32})/g],
    validation: {
      url: "https://api.deepseek.com/chat/completions",
      method: "POST",
      auth_header: "Authorization",
      auth_scheme: "Bearer {}",
      extra_headers: { 'Content-Type': 'application/json' },
      body: { "model": "deepseek-chat", "max_tokens": 1, "messages": [{ "role": "user", "content": "hi" }] }
    }
  }
};

export async function validateKey(provider, apiKey) {
  const config = PROVIDER_CONFIGS[provider.toLowerCase()];
  if (!config) {
    return ["UNKNOWN", "Provider not configured"];
  }

  const val = config.validation;
  const headers = { "User-Agent": "key-validator/2.0" };
  let url = val.url;
  const method = val.method;
  let body = null;

  if (val.body) {
    body = JSON.stringify(val.body);
  }

  if (val.auth_method === "key_param") {
    url += `?key=${apiKey}`;
  } else {
    headers[val.auth_header] = val.auth_scheme.replace("{}", apiKey);
  }

  if (val.extra_headers) {
    Object.assign(headers, val.extra_headers);
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(20000)
      });

      if (res.status === 200) {
        return ["VALID", "Active"];
      } else if (res.status === 401 || res.status === 403 || (res.status === 402 && provider === "openrouter")) {
        return ["INVALID", "Bad key"];
      } else if (res.status === 429) {
        if (attempt < MAX_RETRIES) {
          const sleepMs = INITIAL_BACKOFF_DELAY * Math.pow(2, attempt) * 1000;
          await sleep(sleepMs);
          continue;
        }
        return ["RATE_LIMIT", "Rate limited"];
      } else {
        return ["UNKNOWN", `Status ${res.status}`];
      }
    } catch (err) {
      if (err.name === 'TimeoutError') {
        return ["TIMEOUT", "Timeout"];
      }
      if (attempt === MAX_RETRIES) {
        return ["ERROR", err.message.slice(0, 100)];
      }
    }
  }

  return ["ERROR", "Max retries reached"];
}
