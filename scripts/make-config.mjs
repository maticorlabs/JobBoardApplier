// Make extension/config.json (tokens, URLs, LLM key) so the extension needs
// nothing typed in after loading. Values come from EmailHelper's .env; the
// rest from config.example.json. An existing config.json keeps its values
// except the tokens and URLs found in .env (pass --keep to leave those too).
// Secrets are never printed.
//
//   npm run config                         # ../EmailHelper/.env
//   npm run config -- --env path/to/.env
//   npm run config -- --llm-key <key>      # Groq / xAI / OpenAI key for open questions

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
};
const envFile = path.resolve(arg('env') || path.join(ROOT, '..', 'EmailHelper', '.env'));

const read = async (f) => JSON.parse(await fs.readFile(f, 'utf8'));
const example = await read(path.join(EXT, 'config.example.json'));
const current = await read(path.join(EXT, 'config.json')).catch(() => null);
const cfg = { ...example, ...(current || {}), profile: { ...example.profile, ...(current?.profile || {}) } };

let env = {};
try {
  env = Object.fromEntries(
    (await fs.readFile(envFile, 'utf8'))
      .split(/\r?\n/)
      .filter((l) => /^\s*[A-Z0-9_]+\s*=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
  );
} catch {
  console.log(`no ${envFile}: tokens left as they are`);
}

const keep = process.argv.includes('--keep');
const set = (key, value, secret = true) => {
  if (!value || (keep && cfg[key])) return;
  cfg[key] = value;
  console.log(`${key}: ${secret ? 'set' : value}`);
};
set('apiToken', env.EH_API_TOKEN);
set('linksToken', env.JOB_LINKS_TOKEN);
set('knowledgeToken', env.KNOWLEDGE_SERVICE_TOKEN);
set('linksUrl', env.JOB_LINKS_URL, false);
set('knowledgeUrl', env.KNOWLEDGE_SERVICE_URL, false);
if (env.JOB_LINKS_PORT && !env.JOB_LINKS_URL) set('linksUrl', `http://127.0.0.1:${env.JOB_LINKS_PORT}`, false);

// the LLM: an explicit key, else xAI (Grok), else Groq from .env
const llmKey = arg('llm-key');
if (llmKey) set('llmApiKey', llmKey);
else if (!cfg.llmApiKey && env.XAI_API_KEY) {
  set('llmApiKey', env.XAI_API_KEY);
  set('llmBaseUrl', env.XAI_BASE_URL || 'https://api.x.ai/v1', false);
  set('llmModel', env.XAI_MODEL || 'grok-3-mini', false);
} else if (!cfg.llmApiKey && env.GROQ_API_KEY) {
  set('llmApiKey', env.GROQ_API_KEY);
  set('llmBaseUrl', env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1', false);
  set('llmModel', env.GROQ_MODEL || 'openai/gpt-oss-20b', false);
}

await fs.writeFile(path.join(EXT, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
const missing = ['linksToken', 'apiToken', 'llmApiKey'].filter((k) => !cfg[k]);
console.log(`wrote extension/config.json${missing.length ? ` (still empty: ${missing.join(', ')})` : ''}`);
console.log('Reload the extension in chrome://extensions to use it.');
