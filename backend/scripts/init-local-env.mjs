import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const envFile = new URL('../.env', import.meta.url);
const template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
const local = template.replace(/^(JWT_SECRET|AGENT_KEY_ENC_SECRET)=$/gm,
  (_, name) => `${name}=${randomBytes(32).toString('hex')}`);
writeFileSync(envFile, local, { flag: 'wx', mode: 0o600 });
console.log('Created backend/.env for local use. Keep it private and back up both keys securely.');
