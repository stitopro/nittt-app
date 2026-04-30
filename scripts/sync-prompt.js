/**
 * Copy the active prompt from Obsidian into the repo so prod can read it.
 *
 * Source: $PROMPT_FILE from .env (Obsidian path).
 * Destination: data/prompts/active.md (committed to git, deployed to Render).
 *
 * Workflow: edit prompt in Obsidian → `npm run sync-prompt` → commit → push → Render redeploys.
 */
import dotenv from 'dotenv';
dotenv.config();

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const src = process.env.PROMPT_FILE;
if (!src) {
  console.error('PROMPT_FILE not set in .env — point it at the Obsidian prompt .md');
  process.exit(1);
}

const dst = path.join(__dirname, '..', 'data', 'prompts', 'active.md');

const content = await fs.readFile(src, 'utf8');
await fs.mkdir(path.dirname(dst), { recursive: true });
await fs.writeFile(dst, content, 'utf8');

console.log(`✓ Synced prompt`);
console.log(`  from: ${src}`);
console.log(`  to:   ${dst}`);
console.log(`  size: ${content.length.toLocaleString()} chars`);
console.log(`\nNext: git add data/prompts/active.md && git commit && git push`);
