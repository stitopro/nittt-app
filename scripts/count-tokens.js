/**
 * Use Anthropic's free messages.countTokens() to get an exact token count
 * for the manipulations base. This is what will sit in the system prompt.
 *
 * Run: node scripts/count-tokens.js
 * Requires: ANTHROPIC_API_KEY in .env
 */

import dotenv from 'dotenv';
dotenv.config({ override: true });
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JSON_PATH = path.join(__dirname, '..', 'data', 'manipulations.json');

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY missing. Create .env with the key first.');
  process.exit(1);
}

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

async function main() {
  const json = await fs.readFile(JSON_PATH, 'utf8');
  const parsed = JSON.parse(json);
  console.log(`Cards: ${parsed.count}`);
  console.log(`File size: ${(Buffer.byteLength(json, 'utf8') / 1024).toFixed(1)} KB`);

  // Count tokens for the JSON as it would appear in system prompt
  const result = await client.messages.countTokens({
    model: 'claude-sonnet-4-6',
    system: json,
    messages: [{ role: 'user', content: 'ping' }],
  });

  console.log(`\nExact tokens (Claude Sonnet 4.6 tokenizer): ${result.input_tokens.toLocaleString()}`);

  const ctx = 200_000;
  const usable = ctx - result.input_tokens;
  const percent = ((result.input_tokens / ctx) * 100).toFixed(1);

  console.log(`\nContext used: ${percent}% of 200k`);
  console.log(`Free for system instructions + dialog history + user input + response: ${usable.toLocaleString()} tokens`);

  if (usable < 30_000) {
    console.log('\n⚠️  Tight: <30k free. May need to compress base further.');
  } else if (usable < 60_000) {
    console.log('\n✅ OK: enough room for ~50 message exchange before context fills.');
  } else {
    console.log('\n✅ Comfortable: plenty of room for long conversations.');
  }
}

main().catch(e => { console.error(e); process.exit(1); });
