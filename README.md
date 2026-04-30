# Нить · Разбор ситуации

Локальный backend + статический фронт для приложения «Разбор ситуации».
Принимает голос/текст с описанием эпизода в близких отношениях, возвращает
аналитический разбор с опорой на базу из 44 манипуляций.

## Стек

- **Backend:** Node 20+, Express, ESM. Стримит ответы по SSE.
- **AI разбор:** Anthropic Sonnet 4.6 (`tool_use` инструмент `respond_with_analysis`).
- **Транскрипция голоса:** OpenAI Whisper (`whisper-1`, `language=ru`) через прокси-эндпоинт.
- **Фронт:** один self-contained `public/index.html` (React UMD + Babel standalone + Tailwind CDN).

## Что лежит в репо

```
.
├── server.js                    Express-прокси + раздача статики
├── data/
│   ├── manipulations-lite.json  База 44 манипуляций (lite-вариант для system prompt)
│   ├── manipulations.json       Полная база (для будущего API карточек)
│   └── prompts/
│       └── active.md            Текущий system prompt (копия из Obsidian)
├── public/
│   └── index.html               Фронт (бывший Разбор.html)
└── scripts/
    ├── export-manipulations.js  Vault .md → manipulations.json
    ├── count-tokens.js          Замер токенов промпта
    ├── sync-prompt.js           Obsidian промпт → data/prompts/active.md
    └── sync-frontend.js         dev Разбор.html → public/index.html
```

## Запуск локально

```bash
cp .env.example .env
# вписать ANTHROPIC_API_KEY и OPENAI_API_KEY
npm install
npm start
```

Открыть `http://localhost:3000` — отдаст `public/index.html`, фронт сам сходит
в `/api/analyze` и `/api/transcribe` на том же origin.

## Workflow

**Правка промпта** (источник правды — Obsidian-vault):

```bash
# 1. Отредактировать .md в Obsidian
# 2. Скопировать в репо
npm run sync-prompt
# 3. Перезапустить сервер локально (промпт читается при старте)
# 4. Закоммитить и запушить — Render редеплоится сам
```

**Правка фронта** (источник правды — `Сайт с клод/Разбор.html`):

```bash
npm run sync-frontend
# затем git commit + push
```

## Деплой на Render

- Тип сервиса: **Web Service**
- Build command: `npm install`
- Start command: `npm start`
- Region: Frankfurt (Europe)
- Env vars: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`
- Custom domain: `nittt.ru`
