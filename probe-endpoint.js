/**
 * End-to-end probe of /api/analyze. Hits the local Express server,
 * parses SSE deltas, prints first-chunk latency + final answer + usage.
 */
const t0 = Date.now();
const log = (msg) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

const userMessage = process.argv[2] || 'Подруга говорит: я ради тебя всё бросила, а ты так со мной.';
log(`POST /api/analyze: "${userMessage}"`);

const res = await fetch('http://localhost:3000/api/analyze', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ messages: [{ role: 'user', content: userMessage }] }),
});
log(`status=${res.status} ${res.headers.get('content-type')}`);

let answer = '';
let detected = [];
let usage = null;
let firstDelta = false;
const reader = res.body.getReader();
const decoder = new TextDecoder('utf-8');
let buffer = '';

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  const parts = buffer.split('\n\n');
  buffer = parts.pop() ?? '';
  for (const part of parts) {
    const line = part.split('\n').find((l) => l.startsWith('data: '));
    if (!line) continue;
    let e;
    try { e = JSON.parse(line.slice(6)); } catch { continue; }
    if (e.type === 'delta') {
      if (!firstDelta) { firstDelta = true; log(`first delta`); }
      answer += e.text;
    } else if (e.type === 'done') {
      detected = e.detected_manipulations;
      usage = e.usage;
      log(`done event`);
    } else if (e.type === 'error') {
      log(`ERROR: ${e.error}`);
    }
  }
}

console.log('\n=== ANSWER ===\n' + answer);
console.log('\n=== detected ===');
console.log(detected);
console.log('\n=== usage ===');
console.log(JSON.stringify(usage, null, 2));
const words = answer.trim().split(/\s+/).filter(Boolean).length;
console.log(`\nword count: ${words}`);
console.log(`char count: ${answer.length}`);
