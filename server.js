/**
 * Local Express proxy to Anthropic API for Разбор ситуации.
 *
 * Reads the system prompt from Obsidian (between === НАЧАЛО ПРОМПТА === / === КОНЕЦ ===),
 * injects manipulations.json into {{MANIPULATIONS_BASE}}, exposes POST /api/analyze.
 *
 * Restart the server (Ctrl+C, npm start) after editing the prompt file in Obsidian.
 */

import dotenv from 'dotenv';
dotenv.config({ override: true });

import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY missing in .env');
  process.exit(1);
}

const PORT = parseInt(process.env.PORT || '3000', 10);
// Prompt source. In prod (Render) reads `data/prompts/active.md` from the repo.
// In dev, set PROMPT_FILE in .env to the Obsidian path so edits are picked up
// on restart without a manual sync step.
const PROMPT_FILE = process.env.PROMPT_FILE || path.join(__dirname, 'data', 'prompts', 'active.md');
const BASE_FILE = path.join(__dirname, 'data', 'manipulations-lite.json');
const MODEL = 'claude-sonnet-4-6';
const MAX_OUTPUT_TOKENS = 1024;

async function loadSystemPrompt() {
  const md = await fs.readFile(PROMPT_FILE, 'utf8');
  const base = await fs.readFile(BASE_FILE, 'utf8');

  // Match markers anchored to start of line (multiline flag) so we skip
  // any in-prose mentions of these strings inside backticks earlier in the file.
  const match = md.match(/^=== НАЧАЛО ПРОМПТА ===\s*([\s\S]*?)\s*^=== КОНЕЦ ПРОМПТА ===/m);
  if (!match) throw new Error('Prompt markers not found in ' + PROMPT_FILE);

  let prompt = match[1];
  if (!prompt.includes('{{MANIPULATIONS_BASE}}')) {
    throw new Error('{{MANIPULATIONS_BASE}} placeholder not found in prompt');
  }
  prompt = prompt.replace('{{MANIPULATIONS_BASE}}', base);
  return prompt;
}

const systemPrompt = await loadSystemPrompt();
console.log(`System prompt loaded: ${systemPrompt.length.toLocaleString()} chars`);

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const TOOL = {
  name: 'respond_with_analysis',
  description: 'Send the analytical response to the user along with detected manipulation IDs.',
  input_schema: {
    type: 'object',
    properties: {
      answer_text: {
        type: 'string',
        description: 'Полный текст ответа пользователю на русском языке. Чистый текст, без markdown-разметки (никаких заголовков, звёздочек для жирного, маркированных списков, нумерации). Структура и тон — согласно системному промпту.'
      },
      detected_manipulations: {
        type: 'array',
        items: { type: 'string' },
        description: 'Массив id карточек манипуляций (поле id в базе), реально применённых в разборе. Пустой массив если ничего не определено уверенно. Максимум 4 id.'
      }
    },
    required: ['answer_text', 'detected_manipulations']
  }
};

const app = express();
// Same-origin in prod (backend serves the frontend), but keep CORS so dev
// http-server (port 8080) and any future external callers still work.
app.use(cors({
  origin: [
    'http://localhost:3000', 'http://127.0.0.1:3000',
    'http://localhost:8080', 'http://127.0.0.1:8080',
    'https://nittt.ru', 'https://www.nittt.ru',
  ],
  methods: ['POST', 'GET'],
}));
app.use(express.json({ limit: '5mb' }));

// Serve the static frontend (index.html and any future assets) from public/.
// Same-origin with the API → no CORS needed for in-page fetch calls.
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', model: MODEL, prompt_chars: systemPrompt.length });
});

// Diagnostic endpoint: streams 5 fake SSE deltas over 4 seconds, no Anthropic call.
// Use to isolate frontend SSE handling bugs from backend Anthropic bugs.
app.post('/api/test-stream', async (req, res) => {
  const ts = new Date().toISOString().substring(11, 19);
  console.log(`[${ts}] POST /api/test-stream`);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (data) => res.write('data: ' + JSON.stringify(data) + '\n\n');
  let closed = false;
  // Listen on `res`, not `req` — in Node 18+, req 'close' fires when the request
  // body is fully consumed, not when the client disconnects. res 'close' fires
  // only when the response stream ends (we end it, or socket actually closes).
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
      console.log(`           test-stream: client disconnected`);
    }
  });

  const chunks = ['В этой ', 'ситуации вижу: ', 'тест, ', 'ещё тест.'];
  for (let i = 0; i < chunks.length; i++) {
    if (closed) return;
    send({ type: 'delta', text: chunks[i] });
    await new Promise((r) => setTimeout(r, 800));
  }
  if (closed) return;
  send({ type: 'done', detected_manipulations: ['test-id'], usage: { input_tokens: 0, output_tokens: 0 } });
  res.end();
  console.log(`           test-stream: done`);
});

/**
 * Walks the accumulated tool_use input JSON character by character,
 * decoding the `answer_text` string value as it grows. Returns only the
 * NEW chars beyond what we've already emitted. Robust to partial escapes
 * and \uXXXX in mid-stream — stops cleanly at any incomplete sequence.
 */
function extractAnswerTextDelta(accumulatedJson, alreadyEmittedLength) {
  const startMatch = accumulatedJson.match(/"answer_text"\s*:\s*"/);
  if (!startMatch) return null;

  const valueStart = startMatch.index + startMatch[0].length;
  const remaining = accumulatedJson.substring(valueStart);

  const chars = [];
  let i = 0;
  while (i < remaining.length) {
    const c = remaining[i];
    if (c === '"') break; // end of string (unescaped quote)
    if (c === '\\') {
      if (i + 1 >= remaining.length) break; // hanging backslash, wait
      const next = remaining[i + 1];
      if (next === 'n') chars.push('\n');
      else if (next === 'r') chars.push('\r');
      else if (next === 't') chars.push('\t');
      else if (next === '"') chars.push('"');
      else if (next === '\\') chars.push('\\');
      else if (next === '/') chars.push('/');
      else if (next === 'b') chars.push('\b');
      else if (next === 'f') chars.push('\f');
      else if (next === 'u') {
        if (i + 5 >= remaining.length) break; // wait for full \uXXXX
        const code = parseInt(remaining.substring(i + 2, i + 6), 16);
        if (Number.isNaN(code)) break;
        chars.push(String.fromCharCode(code));
        i += 6;
        continue;
      } else {
        chars.push(next);
      }
      i += 2;
    } else {
      chars.push(c);
      i++;
    }
  }

  const fullText = chars.join('');
  if (fullText.length > alreadyEmittedLength) return fullText.substring(alreadyEmittedLength);
  return null;
}

app.post('/api/analyze', async (req, res) => {
  const { messages } = req.body;
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages array required' });
  }

  const ts = new Date().toISOString().substring(11, 19);
  const lastUser = messages[messages.length - 1]?.content;
  const preview = typeof lastUser === 'string' ? lastUser.substring(0, 60) : '<complex>';
  console.log(`[${ts}] POST /api/analyze · ${messages.length} msgs · "${preview}..."`);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (data) => {
    res.write('data: ' + JSON.stringify(data) + '\n\n');
  };

  // Abort the Anthropic stream when the client disconnects — saves tokens and
  // frees the undici connection slot rather than waiting for BodyTimeout (5min).
  // Listen on `res`, not `req`: in Node 18+ req 'close' fires when the request
  // body is fully consumed (immediately after Express parses JSON), NOT on
  // client disconnect. That false positive was aborting every request at +0.0s.
  const aborter = new AbortController();
  let clientGone = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientGone = true;
      aborter.abort();
    }
  });

  const startedAt = Date.now();
  try {
    const stream = client.messages.stream(
      {
        model: MODEL,
        max_tokens: MAX_OUTPUT_TOKENS,
        system: [
          {
            type: 'text',
            text: systemPrompt,
            cache_control: { type: 'ephemeral' },
          },
        ],
        tools: [TOOL],
        tool_choice: { type: 'tool', name: 'respond_with_analysis' },
        messages,
      },
      { signal: aborter.signal },
    );

    let toolJsonAccumulator = '';
    let emittedTextLength = 0;
    let firstChunkLogged = false;

    for await (const event of stream) {
      if (clientGone) break;

      if (event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta') {
        if (!firstChunkLogged) {
          firstChunkLogged = true;
          console.log(`           first chunk in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
        }
        toolJsonAccumulator += event.delta.partial_json || '';
        const delta = extractAnswerTextDelta(toolJsonAccumulator, emittedTextLength);
        if (delta) {
          emittedTextLength += delta.length;
          send({ type: 'delta', text: delta });
        }
      }
    }

    if (clientGone) return;

    const finalMessage = await stream.finalMessage();
    const u = finalMessage.usage;
    console.log(`           in=${u.input_tokens} out=${u.output_tokens} cache_create=${u.cache_creation_input_tokens ?? 0} cache_read=${u.cache_read_input_tokens ?? 0}`);

    const toolUse = finalMessage.content.find((c) => c.type === 'tool_use');
    if (!toolUse) {
      send({ type: 'error', error: 'No tool_use in response', stop_reason: finalMessage.stop_reason });
      res.end();
      return;
    }

    // If for some reason streaming missed any tail of answer_text, flush the rest now.
    const fullText = toolUse.input.answer_text || '';
    if (fullText.length > emittedTextLength) {
      send({ type: 'delta', text: fullText.substring(emittedTextLength) });
    }

    send({
      type: 'done',
      detected_manipulations: toolUse.input.detected_manipulations || [],
      usage: u,
    });
    res.end();
  } catch (e) {
    if (e?.name === 'AbortError' || aborter.signal.aborted) {
      console.log(`           aborted (client disconnected) after ${((Date.now() - startedAt)/1000).toFixed(1)}s`);
    } else {
      console.error('  Anthropic error:', e.message);
      if (!clientGone) {
        send({ type: 'error', error: e.message });
        res.end();
      }
    }
  }
});

/* ============== TRANSCRIBE (OpenAI Whisper proxy) ============== */
// Accepts multipart/form-data with field `audio`, forwards to OpenAI Whisper,
// returns { text }. Uses memoryStorage — files don't touch disk.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // Whisper API hard limit
});

app.post('/api/transcribe', upload.single('audio'), async (req, res) => {
  const ts = new Date().toISOString().substring(11, 19);
  if (!req.file) {
    return res.status(400).json({ error: 'No audio file in field "audio"' });
  }
  if (!process.env.OPENAI_API_KEY) {
    console.error(`[${ts}] /api/transcribe: OPENAI_API_KEY missing in .env`);
    return res.status(500).json({ error: 'OPENAI_API_KEY not configured on server' });
  }

  const { buffer, mimetype, originalname, size } = req.file;
  const filename = originalname || `audio.${(mimetype.split('/')[1] || 'webm').split(';')[0]}`;
  console.log(`[${ts}] POST /api/transcribe · ${filename} · ${(size / 1024).toFixed(0)} KB · ${mimetype}`);

  try {
    const fd = new FormData();
    fd.append('file', new Blob([buffer], { type: mimetype }), filename);
    fd.append('model', 'whisper-1');
    fd.append('language', 'ru');
    fd.append('response_format', 'json');

    const startedAt = Date.now();
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: fd,
    });

    if (!r.ok) {
      const errBody = await r.text();
      console.error(`           Whisper HTTP ${r.status}: ${errBody.substring(0, 300)}`);
      return res.status(502).json({ error: `Whisper API ${r.status}`, detail: errBody.substring(0, 500) });
    }

    const data = await r.json();
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`           transcribed in ${elapsed}s · ${(data.text || '').length} chars`);
    res.json({ text: data.text || '' });
  } catch (e) {
    console.error('  Whisper error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => {
  console.log(`\n✓ Server: http://localhost:${PORT}`);
  console.log(`  POST /api/analyze     - main endpoint`);
  console.log(`  POST /api/transcribe  - voice → text (Whisper)`);
  console.log(`  GET  /api/health      - status check`);
  console.log(`\nWaiting for requests...`);
});
