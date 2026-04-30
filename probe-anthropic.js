// Direct probe of Anthropic API streaming vs non-streaming, bypassing Express.
// Goal: confirm whether streaming chunks reach this Node process at all.
import dotenv from 'dotenv';
dotenv.config({ override: true });
import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const t0 = Date.now();
const log = (msg) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

const mode = process.argv[2] || 'stream';
log(`mode = ${mode}`);

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let systemPrompt = 'Ты ассистент.';
let tools, tool_choice;
const useV2 = process.argv.includes('--v2');
const useFull = process.argv.includes('--full');
if (useV2 || useFull) {
  const promptFile = useV2
    ? 'C:\\Users\\stito\\Obsidian\\Stito\\Проект Нить\\4 Приложение\\Разбор ситуации — system prompt v2.md'
    : 'C:\\Users\\stito\\Obsidian\\Stito\\Проект Нить\\4 Приложение\\Разбор ситуации — system prompt v1.md';
  const baseFile = useV2 ? 'manipulations-lite.json' : 'manipulations.json';
  const md = await fs.readFile(promptFile, 'utf8');
  const base = await fs.readFile(path.join(__dirname, 'data', baseFile), 'utf8');
  const m = md.match(/^=== НАЧАЛО ПРОМПТА ===\s*([\s\S]*?)\s*^=== КОНЕЦ ПРОМПТА ===/m);
  systemPrompt = m[1].replace('{{MANIPULATIONS_BASE}}', base);
  log(`prompt loaded (${useV2 ? 'v2/lite' : 'v1/full'}): ${systemPrompt.length} chars`);
  tools = [{
    name: 'respond_with_analysis',
    description: 'Send analysis.',
    input_schema: {
      type: 'object',
      properties: {
        answer_text: { type: 'string' },
        detected_manipulations: { type: 'array', items: { type: 'string' } },
      },
      required: ['answer_text', 'detected_manipulations'],
    },
  }];
  tool_choice = { type: 'tool', name: 'respond_with_analysis' };
}

if (mode === 'stream') {
  const params = {
    model: 'claude-sonnet-4-6',
    max_tokens: 800,
    messages: [{ role: 'user', content: 'Подруга говорит: я ради тебя всё бросила, а ты так со мной.' }],
  };
  if (useV2 || useFull) {
    params.system = [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }];
    params.tools = tools;
    params.tool_choice = tool_choice;
    params.max_tokens = 1024;
  }
  const stream = client.messages.stream(params);
  let chunks = 0;
  for await (const event of stream) {
    chunks++;
    let extra = '';
    if (event.delta?.type === 'input_json_delta') extra = ' partial=' + JSON.stringify(event.delta.partial_json);
    if (event.delta?.type === 'text_delta') extra = ' text=' + JSON.stringify(event.delta.text);
    log(`event ${chunks}: ${event.type}${event.delta ? ' / ' + event.delta.type : ''}${extra}`);
  }
  log(`done, ${chunks} events`);
  const final = await stream.finalMessage();
  log(`stop_reason=${final.stop_reason} usage=${JSON.stringify(final.usage)}`);
  log(`final[0]: ${JSON.stringify(final.content[0]).substring(0, 400)}`);
} else {
  const r = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 200,
    messages: [{ role: 'user', content: 'Скажи "тест" 5 раз через запятую и больше ничего.' }],
  });
  log(`response: ${JSON.stringify(r.content[0])}`);
}
