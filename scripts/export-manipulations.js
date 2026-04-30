/**
 * Reads all 44 manipulation cards from Stito's Obsidian vault and produces
 * manipulations.json — the structured base that gets embedded in the system prompt.
 *
 * NEW format (cards refactored to standalone analytical core):
 *   1. Механизм воздействия
 *   2. Потенциальный урон
 *   3. Как обнаружить
 *   4. Шкала сложности обнаружения
 *   5. Защита  (synthesized from old per-example defenses, flowing prose)
 *
 * Examples live separately in 15-примеры/ and are NOT loaded into the API context.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VAULT_CARDS = 'C:\\Users\\stito\\Obsidian\\Stito\\Проект Нить\\1 База знаний (манипуляции)\\10-карточки';
const OUTPUT_FILE = path.join(__dirname, '..', 'data', 'manipulations.json');

// Strip Obsidian wikilinks: "[[Foo bar]]" → "Foo bar"
function stripWikilinks(s) {
  if (typeof s !== 'string') return s;
  return s.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1');
}
function cleanList(arr) {
  return Array.isArray(arr) ? arr.map(stripWikilinks) : [];
}

// Lowercase + transliterate Russian → ASCII for stable JSON ids
const RU_LATIN = {
  а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'yo',ж:'zh',з:'z',и:'i',й:'y',
  к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',
  х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya',
};
function slugify(s) {
  return s.toLowerCase().split('').map(c => RU_LATIN[c] ?? c)
    .join('').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Split body by ## headings. Stops at the cross-link callout (`> [!example] 📚 Примеры…`)
 * so the back-reference doesn't bleed into the Защита section.
 */
function splitBodyBySections(body) {
  const lines = body.split(/\r?\n/);
  const sections = {};
  let current = null;
  let buf = [];
  const flush = () => {
    if (current) {
      // Trim trailing empty lines and a trailing horizontal rule before the callout
      let text = buf.join('\n').replace(/\s+$/, '');
      // If text ends with "---" left over from section separator, drop it
      text = text.replace(/\n+---\s*$/, '');
      sections[current] = text;
    }
    buf = [];
  };
  for (const line of lines) {
    // Stop accumulating into the last section once we hit the example callout
    if (/^>\s*\[!example\]/.test(line)) {
      flush();
      current = null;
      continue;
    }
    const m = /^##\s+\d+\.\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      current = m[1].trim();
    } else if (current) {
      buf.push(line);
    }
  }
  flush();
  return sections;
}

async function readAllCardFiles(rootDir) {
  const out = [];
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(full);
    }
  }
  await walk(rootDir);
  return out;
}

async function main() {
  const files = await readAllCardFiles(VAULT_CARDS);
  console.log(`Found ${files.length} markdown files in vault.`);

  const cards = [];
  const issues = [];

  for (const file of files.sort()) {
    const raw = await fs.readFile(file, 'utf8');
    const { data: meta, content: body } = matter(raw);

    if (!meta['название']) {
      issues.push(`No name in frontmatter: ${file}`);
      continue;
    }

    const sections = splitBodyBySections(body);

    const trim = (s) => (s ?? '').replace(/^[\s\n]+|[\s\n]+$/g, '');

    const card = {
      id: slugify(meta['название']),
      number: meta['номер'] ?? null,
      name: meta['название'],
      category: meta['блок'] ?? null,
      complexity: meta['сложность'] ?? null,
      modes: cleanList(meta['режимы']),
      related: {
        close_to: cleanList(meta['близко_к']),
        do_not_confuse_with: cleanList(meta['не_путать_с']),
        opposite_to: cleanList(meta['противоположно']),
        often_paired_with: cleanList(meta['часто_в_связке_с']),
      },
      mechanism: trim(sections['Механизм воздействия']),
      harm: trim(sections['Потенциальный урон']),
      detection: trim(sections['Как обнаружить']),
      defense: trim(sections['Защита']),
    };

    // Sanity checks per card
    const sanity = [];
    if (!card.mechanism) sanity.push('mechanism missing');
    if (!card.harm) sanity.push('harm missing');
    if (!card.detection) sanity.push('detection missing');
    if (!card.defense) sanity.push('defense missing');
    if (sanity.length) issues.push(`[${card.name}] ` + sanity.join('; '));

    cards.push(card);
  }

  // Sort by number, then name
  cards.sort((a, b) => (a.number ?? 999) - (b.number ?? 999));

  const out = {
    generated_at: new Date().toISOString(),
    count: cards.length,
    cards,
  };
  // Compact JSON — for API consumption. Saves whitespace tokens.
  // For human inspection use manipulations-full-archive.json or re-run with INDENT=2 env var.
  const indent = process.env.INDENT === '2' ? 2 : 0;
  await fs.writeFile(OUTPUT_FILE, JSON.stringify(out, null, indent), 'utf8');

  // Stats
  const json = JSON.stringify(out);
  const bytes = Buffer.byteLength(json, 'utf8');
  // Cyrillic on Claude tokenizer averages ~2 chars per token
  const approxTokens = Math.round(json.length / 2);

  console.log(`\nWrote ${OUTPUT_FILE}`);
  console.log(`Cards: ${cards.length}`);
  console.log(`File size: ${(bytes / 1024).toFixed(1)} KB (${json.length.toLocaleString()} chars)`);
  console.log(`Approx tokens (Claude, Russian-heavy): ~${approxTokens.toLocaleString()}`);

  if (issues.length) {
    console.log(`\nWARNINGS (${issues.length}):`);
    for (const w of issues) console.log('  - ' + w);
  } else {
    console.log('\nAll cards parsed cleanly.');
  }
}

main().catch(e => { console.error(e); process.exit(1); });
