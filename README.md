# Agony AI (Aunt Agony)

A warm, straight-talking "agony aunt" chat app — write or speak what's on your mind and get a thoughtful reply, powered by the AI endpoint you choose.

**Live:** https://jctansg.github.io/agony-ai/

## Features
- Ask-a-question or write-a-letter modes
- On-device voice dictation via Whisper (transformers.js loaded from esm.sh)
- Streaming replies with a stop button and markdown-lite formatting
- Crisis-awareness banner for sensitive situations
- Conversations and drafts persist in this browser
- Dark/light theme, share button, installable PWA with offline cache
- 12 languages: English, 中文, हिन्दी, Español, Français, Bahasa Indonesia, Português, Русский, العربية, 日本語, 한국어, Tiếng Việt

## Languages
English, 中文, हिन्दी, Español, Français, Bahasa Indonesia, Português, Русский, العربية, 日本語, 한국어, Tiếng Việt — pick a language in the topbar.

## AI configuration (BYOK)
- OpenAI-compatible chat-completions endpoint; enter base URL, API key and model in AI settings
- Key stays in this browser's localStorage (`agony-ai.v1`); requests go only to your endpoint
- Optional on-device Whisper dictation — audio is transcribed locally, never uploaded

## Run locally
Any static server from the repo root or this folder:
```bash
python3 -m http.server 8000
# → http://localhost:8000/agony-ai/index.html
```

## Structure
```
agony-ai/
├── index.html … vn.html   # one page per language
├── style.css              # all styles
├── app.js                 # application logic (ES module)
├── i18n.js                # dictionaries + t()/applyStaticI18n()
├── sw.js                  # service worker (PWA offline cache)
├── manifest.webmanifest   # PWA manifest
└── icon.svg / og-image.png
```

## License
MIT
