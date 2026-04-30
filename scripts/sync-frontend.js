/**
 * Copy the dev frontend (Сайт с клод/Разбор.html) into public/index.html
 * so backend serves the latest version locally and to Render.
 *
 * Workflow: edit Разбор.html → `npm run sync-frontend` → commit → push → Render redeploys.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const src = path.join(__dirname, '..', '..', 'Сайт с клод', 'Разбор.html');
const dst = path.join(__dirname, '..', 'public', 'index.html');

let content = await fs.readFile(src, 'utf8');

// Force relative API URLs in the deployed copy. The dev file may still use
// localhost URLs for testing on the http-server (port 8080); the prod copy
// must call /api/* on its own origin.
content = content
  .replace(/const API_URL = 'http:\/\/localhost:3000\/api\/analyze';?/, "const API_URL = '/api/analyze';")
  .replace(/const TRANSCRIBE_URL = 'http:\/\/localhost:3000\/api\/transcribe';?/, "const TRANSCRIBE_URL = '/api/transcribe';");

await fs.mkdir(path.dirname(dst), { recursive: true });
await fs.writeFile(dst, content, 'utf8');

console.log(`✓ Synced frontend`);
console.log(`  from: ${src}`);
console.log(`  to:   ${dst}`);
console.log(`  size: ${content.length.toLocaleString()} chars`);
console.log(`\nNext: git add public/index.html && git commit && git push`);
