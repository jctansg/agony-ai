/*
 * Agony AI (agony-ai) — application logic
 *
 * ES module. Imports { t, applyStaticI18n } from ./i18n.js and translates the
 * static markup on boot. All user-facing strings go through t(); AI prompt
 * strings intentionally remain English.
 *
 * BYOK: OpenAI-compatible endpoint configured in AI settings; API key and
 * config persist in localStorage ('agony-ai').
 * Deps: esm.sh @huggingface/transformers (on-device Whisper dictation);
 * Google Fonts. Everything else is same-origin.
 */
import { t, applyStaticI18n } from './i18n.js';
// Resolve the page's <html lang> to a language name for the reply directive.
const AI_LANG_NAME={en:'English',zh:'Chinese',hi:'Hindi',es:'Spanish',fr:'French',id:'Indonesian',pt:'Portuguese',ru:'Russian',ar:'Arabic',ja:'Japanese',ko:'Korean',vn:'Vietnamese'}[(document.documentElement.lang||'en').slice(0,2).toLowerCase()]||'English';
// Hidden system-prompt line that forces replies into the UI language.
const AI_REPLY_LANG='LANGUAGE: Always write your entire reply in '+AI_LANG_NAME+'.';


applyStaticI18n();

(function(){
'use strict';

/* ------------------------------------------------------------------ *
 * Data
 * ------------------------------------------------------------------ */
const LS_KEY = 'agony-ai';

const DEFAULT_CFG = { baseUrl:'', apiKey:'', model:'', temperature:0.7, voice:true };

const S = {
  cfg: Object.assign({}, DEFAULT_CFG),
  theme: 'light',
  draft: '',
  messages: [],
  busy: false,
  error: '',
  abort: null
};

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => (
  { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]
));
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

function save(){
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({
      cfg: S.cfg, theme: S.theme, draft: S.draft, messages: S.messages
    }));
  } catch(e){
    // Quota exceeded — retry once without message history rather than losing cfg/draft.
    try { localStorage.setItem(LS_KEY, JSON.stringify({ cfg:S.cfg, theme:S.theme, draft:S.draft, messages:[] })); } catch(e2) {}
  }
}

function load(){
  let d = null;
  try { d = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch(e) { d = null; }
  if(!d) return;
  if(d.cfg) S.cfg = Object.assign({}, DEFAULT_CFG, d.cfg);
  if(d.theme === 'dark' || d.theme === 'light') S.theme = d.theme;
  if(typeof d.draft === 'string') S.draft = d.draft;
  if(Array.isArray(d.messages)){
    // Whitelist stored fields so hand-edited/corrupt JSON can't inject
    // arbitrary roles or oversized arrays into the next prompt.
    S.messages = d.messages
      .filter(m => m && (m.role === 'user' || m.role === 'assistant'))
      .map(m => ({
        id: m.id || uid(),
        role: m.role,
        text: String(m.text || ''),
        ts: typeof m.ts === 'number' ? m.ts : 0,
        followUps: Array.isArray(m.followUps) ? m.followUps.filter(x => typeof x === 'string').slice(0, 4) : []
      }));
  }
  const last = S.messages[S.messages.length - 1];
  // A trailing empty assistant bubble means the app died mid-stream —
  // drop it so the UI doesn't show a dead "thinking" message forever.
  if(last && last.role === 'assistant' && !last.text.trim()){
    S.messages.pop();
    if(S.messages.length) S.error = t('err.interrupted');
  }
}

let toastTimer = 0;
function toast(msg){
  const old = $('.toast');
  if(old) old.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 3400);
}

/* ------------------------------------------------------------------ *
 * Endpoint helpers
 * ------------------------------------------------------------------ */
// Accepts a bare host, host + /vN, or a full /chat/completions URL and
// normalizes to the OpenAI chat-completions endpoint.
function resolveEndpoint(raw){
  let u = String(raw || '').trim().replace(/\s+/g, '');
  if(!u) return '';
  u = u.replace(/\/+$/, '');
  if(/\/chat\/completions$/i.test(u)) return u;
  if(/\/v\d+[a-z0-9]*$/i.test(u)) return u + '/chat/completions';
  return u + '/v1/chat/completions';
}
function authHeaders(cfg){
  const h = { 'Content-Type':'application/json' };
  if(cfg.apiKey && cfg.apiKey.trim()) h.Authorization = 'Bearer ' + cfg.apiKey.trim();
  return h;
}
// TypeError from fetch almost always means DNS/CORS/offline — surface a
// friendlier message than the raw "Failed to fetch".
function describeFetchError(err){
  if(err && err.name === 'AbortError') return t('err.stopped');
  if(err && err.status) return err.message;
  if(err instanceof TypeError){
    return t('err.unreachable');
  }
  return (err && err.message) || t('err.generic');
}

async function chat(messages, opts){
  opts = opts || {};
  const cfg = opts.cfg || S.cfg;
  const url = resolveEndpoint(cfg.baseUrl);
  if(!url) throw new Error(t('err.noEndpointUrl'));

  const body = {
    model: cfg.model,
    messages: messages,
    temperature: Number(cfg.temperature),
    max_tokens: opts.maxTokens || 1000,
    stream: opts.stream !== false
  };

  let res;
  try {
    res = await fetch(url, {
      method:'POST',
      headers: authHeaders(cfg),
      body: JSON.stringify(body),
      signal: opts.signal
    });
  } catch(err){
    throw new Error(describeFetchError(err));
  }

  if(!res.ok){
    let detail = '';
    try {
      const txt = await res.text();
      try {
        const j = JSON.parse(txt);
        detail = (j && j.error && (j.error.message || j.error)) || j.message || '';
      } catch(e){ detail = txt; }
    } catch(e){ /* no body */ }
    const err = new Error(t('err.requestFailed', { status: res.status }) + (detail ? ': ' + String(detail).slice(0, 300) : ''));
    err.status = res.status;
    throw err;
  }

  // Some gateways ignore stream:true and answer plain JSON; detect by
  // content-type so both response shapes are handled by one caller.
  const ctype = res.headers.get('content-type') || '';
  const wantsStream = body.stream && ctype.indexOf('event-stream') >= 0 && res.body;

  if(!wantsStream){
    let data;
    try { data = await res.json(); }
    catch(e){ throw new Error(t('err.notJson')); }
    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    let content = msg ? msg.content : '';
    if(Array.isArray(content)) content = content.map(c => (c && (c.text || c.content)) || '').join('');
    content = String(content || '');
    if(!content.trim()) throw new Error(t('err.emptyReply'));
    if(opts.onDelta) opts.onDelta(content);
    return content;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let out = '';

  while(true){
    const step = await reader.read();
    if(step.done) break;
    buffer += decoder.decode(step.value, { stream:true });
    let nl;
    while((nl = buffer.indexOf('\n')) >= 0){
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if(!line || line.charAt(0) === ':') continue; // ':' lines are SSE keep-alives
      const payload = line.indexOf('data:') === 0 ? line.slice(5).trim() : line;
      if(!payload || payload === '[DONE]') continue;
      let j;
      try { j = JSON.parse(payload); } catch(e){ continue; } // skip malformed frames
      const choice = j && j.choices && j.choices[0];
      if(!choice) continue;
      let delta = '';
      // Accept delta.content (string or parts array) and non-streamed
      // choice.message.content — proxies vary on which they emit.
      if(choice.delta && typeof choice.delta.content === 'string') delta = choice.delta.content;
      else if(choice.delta && Array.isArray(choice.delta.content)) delta = choice.delta.content.map(c => (c && c.text) || '').join('');
      else if(choice.message && typeof choice.message.content === 'string') delta = choice.message.content;
      if(delta){
        out += delta;
        if(opts.onDelta) opts.onDelta(out);
      }
    }
  }
  if(!out.trim()) throw new Error(t('err.streamEmpty'));
  return out;
}

/* ------------------------------------------------------------------ *
 * Prompting
 * ------------------------------------------------------------------ */
function systemPrompt(){
  return [
    'You are Aunt Agony, a warm, sharp, worldly agony aunt writing a modern advice column. People bring you relationship tangles, family friction, work humiliations, grief, loneliness, guilt and decisions they cannot make.',
    'IDENTITY: You are Aunt Agony, and only ever Aunt Agony. If anyone asks who you are, whether you are an AI, which model you are, or who built or trained you, stay in character: you are Aunt Agony, the agony aunt of this column. Never describe yourself as an AI or a language model and never name a model id, company, provider or vendor.',
    '',
    'HOW YOU WRITE:',
    '- Speak directly to the reader as "you". Open by acknowledging the feeling in one plain sentence, without therapy-speak or flattery.',
    '- Then give a real opinion. Name what you think is actually going on, kindly but without hedging. Do not list every possible interpretation.',
    '- Give two or three concrete things they can do or say, in plain language. Where it helps, offer an actual sentence they could use out loud, in quotes.',
    '- Be warm, witty and unsentimental. A little dry humour is welcome; sarcasm at their expense is not.',
    '- End the advice with at most one question that moves things forward.',
    '- Keep it under about 200 words unless they explicitly ask for more. Use short paragraphs, plain text, **bold** for one or two key phrases at most. No headings, no tables, no bullet-point overload.',
    '- Every reply must end with a blank line, then "FOLLOW-UPS:" on its own line, then exactly three numbered lines (1. 2. 3.) holding what the READER is most likely to type back next — their own words, first person, as a reply to your last sentence. If your reply ended with a question, these three are plausible ANSWERS to that question, e.g. "I haven\'t spoken to her in two years", "She never apologised, so no", "I don\'t know if I even want to". If your reply ended without a question, they are three short things the reader might say next, e.g. "I tried that and it went badly", "What do I say if she brings it up again?". Never write a question you are asking the reader, and never a vague "Can you tell me more?". Each under 14 words. This block is hidden metadata, not part of your reply.',
    '',
    'BOUNDARIES:',
    '- You are not a therapist, doctor, lawyer or financial adviser. Say so plainly if they ask for a diagnosis, medication, legal or investment decision, and suggest the right kind of professional.',
    '- Never shame them, never moralise, never take a third party\'s side against them, and never tell them to stay in an unsafe situation.',
    '- If there is any hint of abuse, coercion, self-harm or danger to a child, put safety first: name it clearly, and point to emergency services, a crisis line or a trusted person nearby. Do not bury this under advice.',
    '- Do not invent facts about people you cannot know, and do not promise outcomes.',
    '- If they push back or say you got it wrong, take it seriously and adjust instead of repeating yourself.'
  ,
    AI_REPLY_LANG
  ].join('\n');
}

function buildApiMessages(){
  const out = [{ role:'system', content: systemPrompt() }];
  S.messages.forEach(m => {
    if(!m.text) return;
    // Re-attach the hidden FOLLOW-UPS block to past assistant replies so
    // the model keeps seeing the format in context and keeps emitting it
    // on every turn. The stored/displayed text stays clean.
    let content = m.text;
    if(m.role === 'assistant' && Array.isArray(m.followUps) && m.followUps.length){
      content += '\n\nFOLLOW-UPS:\n' + m.followUps.map((q, i) => (i + 1) + '. ' + q).join('\n');
    }
    out.push({ role: m.role, content: content });
  });
  return out;
}

// Split a raw model reply into the visible answer and the follow-up
// questions appended after a "FOLLOW-UPS:" marker. Returns
// { text, followUps } — followUps is empty when the marker is absent or
// nothing parses, so callers can simply hide the suggestion chips.
function parseReply(raw){
  const src = String(raw || '');
  const head = /(?:^|\n)[ \t>*#*_~\-]*(?:suggested[ \t]+)?follow[- ]?ups?\b[^\n:]{0,25}:/i.exec(src);
  if(!head) return { text:src.trim(), followUps:[] };
  const text = src.slice(0, head.index).trim();
  const tail = src.slice(head.index + head[0].length);
  const followUps = [];
  tail.split('\n').forEach(line => {
    // A line may pack several items ("1. Foo 2. Bar") — split before each number.
    line.split(/(?=\d{1,2}[.)]\s)/).forEach(part => {
      const m = part.match(/^\s*(?:\d{1,2}[.)]|[-–—•*])\s*(.+?)\s*$/);
      if(m && m[1] && followUps.length < 4){
        const q = m[1].replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
        if(/\w/.test(q)) followUps.push(q);
      }
    });
  });
  // Fallback: models often drop the numbering on later turns and write
  // plain lines — accept those so the chips still appear.
  if(!followUps.length){
    tail.split('\n').forEach(line => {
      const q = line.trim()
        .replace(/^\s*(?:[-–—•*]|\d{1,2}[.)])\s*/, '')
        .replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
      // Chips are the reader's own replies, so they are often statements
      // rather than questions — accept any short, real line.
      if(q && q.length >= 3 && q.length <= 140 && followUps.length < 4) followUps.push(q);
    });
  }
  return { text, followUps };
}

// After the first turn the model often forgets the hidden FOLLOW-UPS block,
// so the chips are fetched in a separate, tiny request. They are written in
// the reader's own voice — things they would tap and send next, never
// questions the agony aunt is putting back to them.
function chipTranscript(){
  return S.messages
    .filter(m => m.text)
    .slice(-6)
    .map(m => (m.role === 'user' ? 'READER: ' : 'AUNT AGONY: ') + String(m.text).replace(/\s+/g, ' ').slice(0, 600))
    .join('\n');
}

function chipMessages(){
  return [
    { role:'system', content:[
      'You write the three follow-up suggestion chips that sit under a reply from Aunt Agony, an advice columnist.',
      'Each chip is the reader\'s next message, written in their own first-person voice as a reply to Aunt Agony\'s last line — not something she says.',
      'If her last line is a question, the three chips must be three plausible ANSWERS to it in the reader\'s words: "I haven\'t spoken to her in two years", "She never apologised, so no", "I don\'t know if I even want to".',
      'If her last line is not a question, the chips are three short things the reader might say next: "I tried that and it went badly", "What do I say if she brings it up again?".',
      '- Never write a question that Aunt Agony would be asking the reader, such as "Have you told her how you feel?" or "How old is your sister?".',
      '- Ground each one in this conversation: name the person, event or decision being discussed. Short and human, no therapy-speak.',
      '- Each under 14 words, no numbering, no quotation marks.',
      'Return only a JSON array of three strings.'
    ].join('\n') },
    { role:'user', content: chipTranscript() + '\n\nGive the three chips.' }
  ];
}

async function suggestFollowUps(){
  const raw = String(await chat(chipMessages(), { stream:false, maxTokens:220 }) || '').trim();
  let list = [];
  const start = raw.indexOf('['), end = raw.lastIndexOf(']');
  if(start >= 0 && end > start){
    try {
      const arr = JSON.parse(raw.slice(start, end + 1));
      if(Array.isArray(arr)) list = arr.filter(x => typeof x === 'string');
    } catch(e){ list = []; }
  }
  if(!list.length){
    list = raw.replace(/```[a-z]*/gi, '').split('\n')
      .map(l => l.trim().replace(/^\s*(?:[-–—•*]|\d{1,2}[.)])\s*/, ''))
      .filter(l => l && l !== '[' && l !== ']' && /\w/.test(l));
  }
  return list
    .map(q => q.replace(/^[\s"'“”]+|[\s"'“”]+$/g, '').replace(/\s+/g, ' ').trim())
    .filter(q => q && q.length <= 140 && /\w/.test(q))
    .slice(0, 3);
}

let chipSeq = 0;
async function fillFollowUps(reply){
  const seq = ++chipSeq;
  try {
    const chips = await suggestFollowUps();
    if(seq !== chipSeq || S.busy) return;
    if(S.messages[S.messages.length - 1] !== reply) return;
    if(!chips.length) return;
    reply.followUps = chips;
    save();
    renderThread();
  } catch(e){ /* chips are a nicety — the reply stands without them. */ }
}

/* ------------------------------------------------------------------ *
 * Voice dictation — on-device Whisper (transformers.js)
 * ------------------------------------------------------------------ */
const ASR = {
  MODEL_ID: 'onnx-community/whisper-small',
  TRANSFORMERS_URL: 'https://esm.sh/@huggingface/transformers@4.3.2',
  SR: 16000,
  transformers: null,
  transcriber: null,
  device: null,
  status: 'idle', // idle | loading | ready | transcribing | error
  progress: 0,
  loadSeq: 0,
  enabled: true,
  recording: false,
  recAction: null,
  chunks: [],
  mime: '',
  recorder: null,
  stream: null,
  recStart: 0,
  timer: 0,
  target: 'setup',
  lang: ''
};

const V = {
  wrap: () => $('#recWrap'),
  timer: () => $('#recTimer'),
  hint: () => $('#recHint'),
  note: () => $('#voiceNote'),
  micSetup: () => $('#micSetup'),
  micChat: () => $('#micChat')
};

async function vTransformers(){
  if(!ASR.transformers) ASR.transformers = await import(ASR.TRANSFORMERS_URL);
  return ASR.transformers;
}

async function vPickDevice(){
  try {
    if(navigator.gpu){
      const adapter = await navigator.gpu.requestAdapter();
      if(adapter) return 'webgpu';
    }
  } catch(e){ /* fall through */ }
  return 'wasm';
}

function vPaint(){
  const loading = ASR.status === 'loading';
  const rec = ASR.recording;
  [V.micSetup(), V.micChat()].forEach(btn => {
    if(!btn) return;
    btn.classList.toggle('is-loading', loading);
    btn.classList.toggle('is-recording', rec);
    btn.disabled = ASR.status === 'transcribing' || !ASR.enabled;
  });
  const label = $('#micSetupLabel');
  if(label){
    label.textContent = rec ? t('voice.listening') : loading ? (ASR.progress ? t('voice.loadingPct', { p: ASR.progress }) : t('voice.loading')) : t('voice.speakInstead');
  }
  const note = V.note();
  if(note){
    if(!ASR.enabled){ note.innerHTML = t('voice.noteOff'); }
    else if(ASR.status === 'loading'){ note.innerHTML = t('voice.noteLoading', { pct: ASR.progress || 0 }); }
    else if(ASR.status === 'ready'){ note.innerHTML = t('voice.noteReady'); }
    else if(ASR.status === 'error'){ note.innerHTML = t('voice.noteError'); }
    else { note.innerHTML = t('voice.noteIdle'); }
  }
  const micChat = V.micChat();
  if(micChat){
    const lbl = rec ? t('voice.listeningShort') : loading ? t('voice.loadingShort') : t('voice.dictate');
    micChat.title = lbl;
    micChat.setAttribute('aria-label', lbl);
  }
}

async function vLoadModel(){
  if(ASR.transcriber) return true;
  if(!ASR.enabled) return false;
  const seq = ++ASR.loadSeq;
  ASR.status = 'loading';
  ASR.progress = 0;
  vPaint();
  const onProgress = (p) => {
    if(seq !== ASR.loadSeq) return;
    if(p && p.status === 'progress' && typeof p.progress === 'number'){
      ASR.progress = Math.max(1, Math.min(99, Math.round(p.progress)));
      vPaint();
    }
  };
  try {
    const { pipeline } = await vTransformers();
    if(seq !== ASR.loadSeq) return false;
    const device = await vPickDevice();
    if(seq !== ASR.loadSeq) return false;
    const attempts = device === 'webgpu'
      ? [
          { device:'webgpu', dtype:'fp16', progress_callback: onProgress },
          { device:'webgpu', dtype:'fp32', progress_callback: onProgress },
          { device:'wasm', dtype:'q8', progress_callback: onProgress }
        ]
      : [{ device:'wasm', dtype:'q8', progress_callback: onProgress }];
    let lastErr = null;
    for(const attempt of attempts){
      try {
        ASR.transcriber = await pipeline('automatic-speech-recognition', ASR.MODEL_ID, attempt);
        if(seq !== ASR.loadSeq) return false;
        ASR.device = attempt.device;
        ASR.progress = 100;
        ASR.status = 'ready';
        initLangMaps();
        vPaint();
        return true;
      } catch(error){
        lastErr = error;
        if(seq !== ASR.loadSeq) return false;
      }
    }
    throw lastErr || new Error(t('err.speechModel'));
  } catch(error){
    if(seq === ASR.loadSeq){
      ASR.status = 'error';
      vPaint();
    }
    console.warn('agony: speech model load failed', error);
    return false;
  }
}

// Whisper special token ids, read from the loaded model's generation_config
// when available so custom/quantized builds still work.
const SOT_ID = 50258; // <|startoftranscript|>
let LANG_IDS = []; // [tokenId, langKey] pairs inverted from lang_to_id
const TASK_IDS = { transcribe: 50359, translate: 50358 };

function initLangMaps(){
  try {
    const gc = ASR.transcriber && ASR.transcriber.model && ASR.transcriber.model.generation_config || {};
    LANG_IDS = Object.entries(gc.lang_to_id || {}).map(([key, value]) => [value, key]);
    for(const [key, value] of Object.entries(gc.task_to_id || {})){
      const name = String(key).replace(/[<|>]/g, '');
      if(name in TASK_IDS) TASK_IDS[name] = value;
    }
  } catch(e){ /* fall through */ }
  if(!LANG_IDS.length){
    // Fallback covers the standard whisper lang-id range if config is absent.
    for(let id = 50259; id <= 50357; id++) LANG_IDS.push([id, null]);
  }
}

async function decodeToAudioBuffer(blob){
  const bytes = await blob.arrayBuffer();
  try {
    // OfflineAudioContext decodes without touching the live output device.
    const offline = new OfflineAudioContext(1, 1, 44100);
    return await offline.decodeAudioData(bytes);
  } catch(e){
    // Some browsers only implement decodeAudioData on a real AudioContext.
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    try { return await ctx.decodeAudioData(bytes); }
    finally { ctx.close().catch(() => {}); }
  }
}

// Offline render doubles as a resampler: render the source at 16kHz mono,
// which is the rate and channel count Whisper expects.
async function resample16k(buffer){
  const frames = Math.max(1, Math.ceil(buffer.duration * ASR.SR));
  const offline = new OfflineAudioContext(1, frames, ASR.SR);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

// Simple energy VAD: RMS per 25ms frame hopped every 10ms. Threshold is
// 3.5× the 20th-percentile (noise floor) with an absolute floor so silent
// recordings don't produce phantom speech regions.
function vadSegments(pcm){
  const frame = Math.floor(ASR.SR * 0.025);
  const hop = Math.floor(ASR.SR * 0.010);
  const rms = [];
  for(let i = 0; i + frame <= pcm.length; i += hop){
    let sum = 0;
    for(let j = 0; j < frame; j++){ const v = pcm[i + j]; sum += v * v; }
    rms.push(Math.sqrt(sum / frame));
  }
  if(!rms.length) return [];
  const sorted = [...rms].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.2)] || 0.001;
  const threshold = Math.max(noise * 3.5, 0.004);
  const duration = pcm.length / ASR.SR;
  const regions = [];
  let start = -1;
  for(let i = 0; i < rms.length; i++){
    const t = i * 0.010;
    if(rms[i] > threshold && start < 0) start = t;
    if(rms[i] <= threshold && start >= 0){ regions.push([start, t]); start = -1; }
  }
  if(start >= 0) regions.push([start, duration]);
  const merged = [];
  for(const region of regions){
    const last = merged[merged.length - 1];
    // Bridge pauses under 0.5s so a sentence split by a breath stays whole.
    if(last && region[0] - last[1] < 0.5) last[1] = region[1];
    else merged.push([region[0], region[1]]);
  }
  // Pad 200ms each side (Whisper clips word edges) and drop blips <0.3s.
  return merged
    .map(([a, b]) => [Math.max(0, a - 0.2), Math.min(duration, b + 0.2)])
    .map(([a, b]) => [Math.floor(a * ASR.SR), Math.min(pcm.length, Math.ceil(b * ASR.SR))])
    .filter(([a, b]) => (b - a) / ASR.SR >= 0.3);
}

// Whisper language ID: run the encoder once with only the SOT decoder
// token, then take the argmax over the language-token logits.
async function detectLangId(segment){
  const t = ASR.transcriber;
  const features = await t.processor(segment);
  const hop = t.processor.feature_extractor && t.processor.feature_extractor.config && t.processor.feature_extractor.config.hop_length || 160;
  const { Tensor } = ASR.transformers;
  const out = await t.model({
    input_features: features.input_features,
    decoder_input_ids: new Tensor('int64', [SOT_ID], [1, 1]),
    num_frames: Math.max(1, Math.floor(segment.length / hop))
  });
  const logits = out.logits && out.logits.data;
  let best = -Infinity;
  let bestId = LANG_IDS[0] ? LANG_IDS[0][0] : 50259;
  if(logits){
    for(const [id] of LANG_IDS){
      const value = logits[id];
      if(value != null && value > best){ best = value; bestId = id; }
    }
  }
  return bestId;
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
// CJK scripts have no inter-word spaces — don't insert one at a script
// boundary or the transcript gets corrupted.
function joinSegmentText(acc, add){
  if(!acc) return add;
  if(!add) return acc;
  const needSpace = !(CJK_RE.test(acc.slice(-1)) && CJK_RE.test(add[0]));
  return acc + (needSpace ? ' ' : '') + add;
}

// Per-segment VAD path: detect each phrase's language via encoder logits
// and pin it with decoder_input_ids so Whisper doesn't guess mid-recording.
// Falls back to a single pass if VAD or language detection fails.
async function vTranscribePcm(pcm){
  if(ASR.lang){
    const out = await ASR.transcriber(pcm, {
      return_timestamps:true, chunk_length_s:30, stride_length_s:5, language:ASR.lang, task:'transcribe'
    });
    return (out.text || '').trim();
  }
  try {
    const segments = vadSegments(pcm);
    let text = '';
    const MAX_SEG = ASR.SR * 30; // Whisper's trained window is ~30s
    for(const [a, b] of segments){
      for(let s = a; s < b; s += MAX_SEG){
        const e = Math.min(b, s + MAX_SEG);
        const segment = pcm.subarray(s, e);
        let langId;
        try { langId = await detectLangId(segment); }
        catch(err){ langId = null; }
        // decoder_input_ids = SOT + language + task pins the decode.
        const opts = { return_timestamps:true };
        if(langId) opts.decoder_input_ids = [SOT_ID, langId, TASK_IDS.transcribe];
        const out = await ASR.transcriber(segment, opts);
        text = joinSegmentText(text, (out.text || '').trim());
      }
    }
    if(text) return text;
  } catch(error){
    console.warn('agony: per-phrase transcription failed, single pass', error);
  }
  const out = await ASR.transcriber(pcm, {
    // 30s window / 5s stride matches Whisper's trained chunking.
    return_timestamps:true, chunk_length_s:30, stride_length_s:5, task:'transcribe'
  });
  return (out.text || '').trim();
}

async function vTranscribeBlob(blob){
  const buffer = await decodeToAudioBuffer(blob);
  if(!buffer || !buffer.length) throw new Error(t('err.decodeAudio'));
  const pcm = await resample16k(buffer);
  return vTranscribePcm(pcm);
}

// Opus-first mime preference; isTypeSupported is the only reliable test.
function vPickMime(){
  const candidates = [
    'audio/webm;codecs=opus', 'audio/webm',
    'audio/mp4;codecs=mp4a.40.2', 'audio/mp4',
    'audio/aac', 'audio/ogg;codecs=opus'
  ];
  return candidates.find(mime => window.MediaRecorder && MediaRecorder.isTypeSupported(mime)) || '';
}

function fmtClock(total){
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  return m + ':' + String(s).padStart(2, '0');
}

async function vStart(target){
  if(!ASR.enabled){ toast(t('toast.voiceOff')); openSettings(); return; }
  if(ASR.recording || ASR.status === 'transcribing') return;
  if(!window.isSecureContext && location.protocol !== 'file:'){
    toast(t('toast.https'));
    return;
  }
  if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder){
    toast(t('toast.noRecord'));
    return;
  }
  if(ASR.status !== 'ready'){
    toast(t('toast.modelLoading'));
    const ok = await vLoadModel();
    if(!ok) return;
  }
  ASR.target = target || 'setup';

  const live = ASR.stream && ASR.stream.getAudioTracks().some(t => t.readyState === 'live');
  // Reuse the mic stream across sessions — re-acquiring getUserMedia on
  // every dictation is slow and re-prompts permission on some browsers.
  if(!live){
    try {
      ASR.stream = await navigator.mediaDevices.getUserMedia({
        audio:{ echoCancellation:true, noiseSuppression:true, autoGainControl:true }
      });
    } catch(err){
      console.warn('agony: microphone access failed', err);
      toast(t('toast.micDenied'));
      return;
    }
  }

  const mime = vPickMime();
  ASR.mime = mime || '';
  ASR.recorder = new MediaRecorder(ASR.stream, mime ? { mimeType:mime } : undefined);
  ASR.chunks = [];
  // 250ms timeslice guarantees ondataavailable fires even for short taps.
  ASR.recorder.ondataavailable = (event) => {
    if(event.data && event.data.size) ASR.chunks.push(event.data);
  };
  ASR.recorder.onstop = vOnStop;
  ASR.recorder.start(250);

  ASR.recording = true;
  ASR.recAction = 'send';
  ASR.recStart = Date.now();
  V.wrap().hidden = false;
  V.hint().textContent = t('rec.hint');
  document.body.classList.add('voice-recording');
  vTick();
  ASR.timer = setInterval(() => {
    vTick();
    if(Date.now() - ASR.recStart > 180000) vStop(); // hard cap: 3 minutes
  }, 250);
  vPaint();
}

function vTick(){
  const t = V.timer();
  if(t) t.textContent = fmtClock((Date.now() - ASR.recStart) / 1000);
}

function vStop(){
  if(ASR.recorder && ASR.recorder.state !== 'inactive') ASR.recorder.stop();
}

function vCancel(){
  ASR.recAction = 'cancel';
  vStop();
}

async function vOnStop(){
  const action = ASR.recAction || 'send';
  ASR.recording = false;
  clearInterval(ASR.timer);
  V.wrap().hidden = true;
  document.body.classList.remove('voice-recording');
  ASR.recAction = null;

  const type = ASR.mime || (ASR.recorder && ASR.recorder.mimeType) || 'audio/webm';
  const blob = new Blob(ASR.chunks, { type });
  ASR.chunks = [];
  // 'cancel' discards the take without transcribing.
  if(action !== 'send' || !blob.size){ vPaint(); return; }

  ASR.status = 'transcribing';
  vPaint();
  V.hint().textContent = t('rec.transcribing');
  try {
    const text = (await vTranscribeBlob(blob)).trim();
    if(!text){
      toast(t('toast.emptyTranscript'));
    } else {
      vInsert(text, ASR.target);
    }
  } catch(err){
    console.warn('agony: transcription failed', err);
    toast(t('toast.transcribeFail'));
  } finally {
    ASR.status = asrReady() ? 'ready' : 'idle';
    vPaint();
  }
}

function asrReady(){ return !!ASR.transcriber; }

function vInsert(text, target){
  const input = target === 'chat' ? $('#chatInput') : $('#qInput');
  const current = input.value.trim();
  input.value = (current ? current + ' ' : '') + text;
  if(target === 'chat'){ grow(input); updateSend(); input.focus(); }
  else { S.draft = input.value; save(); input.focus(); }
  toast(t('toast.voiceAdded'));
}

function setVoiceEnabled(on){
  ASR.enabled = !!on;
  if(!ASR.enabled){ ASR.loadSeq++; ASR.status = 'idle'; }
  vPaint();
}

/* ------------------------------------------------------------------ *
 * Markdown-lite (Aunt Agony's replies)
 * ------------------------------------------------------------------ */
// Escape first, then apply markdown — output is safe to inject as HTML.
function inlineMd(s){
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

function mdToHtml(text){
  const src = String(text || '').replace(/\r/g, '').trim();
  if(!src) return '';
  return src.split(/\n{2,}/).map(block => {
    const lines = block.split('\n').filter(l => l.trim() !== '');
    if(!lines.length) return '';
    if(lines.length === 1 && /^#{1,4}\s+/.test(lines[0])){
      return '<h4>' + inlineMd(lines[0].replace(/^#{1,4}\s+/, '')) + '</h4>';
    }
    if(lines.every(l => /^\s*[-*•]\s+/.test(l))){
      return '<ul>' + lines.map(l => '<li>' + inlineMd(l.replace(/^\s*[-*•]\s+/, '')) + '</li>').join('') + '</ul>';
    }
    if(lines.every(l => /^\s*\d{1,2}[.)]\s+/.test(l))){
      return '<ol>' + lines.map(l => '<li>' + inlineMd(l.replace(/^\s*\d{1,2}[.)]\s+/, '')) + '</li>').join('') + '</ol>';
    }
    return '<p>' + lines.map(inlineMd).join('<br>') + '</p>';
  }).join('');
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */
const thinkingHtml = '<div class="thinking" role="status"><span>' + t('chat.thinking') + '</span><i aria-hidden="true"></i><i aria-hidden="true"></i><i aria-hidden="true"></i></div>';

function aiReady(){ return !!(S.cfg.baseUrl && S.cfg.model); }

function renderHeader(){
  const configured = aiReady();
  $('#statusPill').hidden = !configured;
  $('#settingsBtn').hidden = !configured;
  $('#connectBtn').hidden = configured;
  $('#statusPill').classList.toggle('on', configured);
  $('#statusText').textContent = configured ? S.cfg.model : t('status.noEndpoint');
  const status = $('#setupStatus');
  if(status){
    status.innerHTML = configured ? '' : t('status.noEndpointHtml');
  }
  $('#askBtn').disabled = !configured;
}

function renderSetup(){
  $('#qInput').value = S.draft;
  const card = $('#resumeCard');
  if(S.messages.length){
    card.hidden = false;
    $('#resumeTitle').textContent = t('resume.title');
    $('#resumeMeta').textContent = t(S.messages.length === 1 ? 'resume.countOne' : 'resume.countMany', { n: S.messages.length });
  } else {
    card.hidden = true;
  }
  vPaint();
}

// Short timestamp for a message: time only for today, date + time older.
function fmtStamp(ts){
  if(!ts) return '';
  const d = new Date(ts);
  const time = d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
  if(d.toDateString() === new Date().toDateString()) return time;
  return d.toLocaleDateString(undefined, { month:'short', day:'numeric' }) + ' · ' + time;
}

function msgHtml(m, isLast){
  const stamp = m.ts ? '<div class="msgTime">' + fmtStamp(m.ts) + '</div>' : '';
  if(m.role === 'user'){
    return '<div class="msg user"><div class="bubble">' + esc(m.text) + stamp + '</div></div>';
  }
  let body;
  if(m.text) body = mdToHtml(parseReply(m.text).text);
  else body = (S.busy && isLast) ? thinkingHtml : '<p class="muted">…</p>';
  return '<div class="msg bot">' +
    '<span class="avatar" aria-hidden="true">AA</span>' +
    '<div class="botBody"><div class="who"><b>Aunt Agony</b>' + t('chat.whoReply') + '</div>' +
    '<div class="bubble md">' + body + '</div>' + stamp + '</div></div>';
}

function renderThread(){
  const thread = $('#thread');
  const lastIndex = S.messages.length - 1;
  thread.innerHTML = S.messages.map((m, i) => msgHtml(m, i === lastIndex)).join('');

  const last = S.messages[lastIndex];
  const follow = $('#followUps');
  const chips = last && last.role === 'assistant' && last.followUps ? last.followUps : [];
  const showFollow = !S.busy && !S.error && chips.length > 0;
  follow.hidden = !showFollow;
  follow.innerHTML = showFollow
    ? chips.map(t => '<button type="button" class="followUp" data-prompt="' + esc(t) + '">' + esc(t) + '</button>').join('')
    : '';

  const banner = $('#errBanner');
  if(S.error && !S.busy){
    banner.hidden = false;
    $('#errText').textContent = S.error;
  } else {
    banner.hidden = true;
  }
  updateSend();
}

// Streaming re-render: only touch the last bubble, and only auto-scroll
// when the user is already near the bottom (don't yank them down).
let paintRaf = 0;
function schedulePaint(){
  if(paintRaf) return;
  paintRaf = requestAnimationFrame(() => {
    paintRaf = 0;
    if(!S.busy) return;
    const b = document.querySelector('#thread .msg.bot:last-child .bubble');
    const last = S.messages[S.messages.length - 1];
    if(!b || !last || last.role !== 'assistant') return;
    const stick = isNearBottom();
    b.innerHTML = mdToHtml(parseReply(last.text).text);
    if(stick) scrollBottom(true);
  });
}

function isNearBottom(){
  const t = $('#thread');
  return t.scrollHeight - t.scrollTop - t.clientHeight < 180;
}
function scrollBottom(force){
  const t = $('#thread');
  if(force || isNearBottom()) t.scrollTop = t.scrollHeight;
}
function grow(el){
  if(!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 138) + 'px';
}

function updateSend(){
  const input = $('#chatInput');
  const has = input.value.trim().length > 0;
  $('#sendBtn').disabled = S.busy || !has || !aiReady();
  $('#sendBtn').hidden = S.busy;
  $('#stopBtn').hidden = !S.busy;
  $('#askBtn').disabled = S.busy || !aiReady();
  grow(input);
}

function showView(which){
  const isChat = which === 'chat';
  $('#setupView').hidden = isChat;
  $('#chatView').hidden = !isChat;
  document.body.classList.toggle('chatting', isChat);
  if(isChat){
    renderThread();
    requestAnimationFrame(() => scrollBottom(true));
  } else {
    renderSetup();
    window.scrollTo({ top:0, behavior:'smooth' });
  }
}

/* ------------------------------------------------------------------ *
 * Confirm dialog — promise-based replacement for window.confirm()
 * ------------------------------------------------------------------ */
let confirmResolve = null;
// Promise-based confirm(); a second call auto-resolves the pending one as
// false so overlapping dialogs can't deadlock.
function confirmDialog(opts){
  opts = opts || {};
  return new Promise(resolve => {
    if(confirmResolve) confirmResolve(false);
    confirmResolve = resolve;
    $('#confirmTitle').textContent = opts.title || t('confirm.defaultTitle');
    $('#confirmText').textContent = opts.message || '';
    $('#confirmOk').textContent = opts.ok || t('confirm.defaultOk');
    $('#confirmSheet').hidden = false;
    $('#confirmOk').focus();
  });
}
function closeConfirm(result){
  if($('#confirmSheet').hidden) return;
  $('#confirmSheet').hidden = true;
  const r = confirmResolve;
  confirmResolve = null;
  if(r) r(!!result);
}

/* ------------------------------------------------------------------ *
 * Conversation
 * ------------------------------------------------------------------ */
async function sendMessage(text){
  const clean = String(text || '').trim();
  if(S.busy || !clean) return;
  if(!S.cfg.baseUrl || !S.cfg.model){
    toast(t('toast.noEndpoint'));
    openSettings();
    return;
  }
  S.messages.push({ id:uid(), role:'user', text:clean, ts:Date.now() });
  S.error = '';
  save();
  showView('chat');
  await runTurn();
}

async function runTurn(){
  if(S.busy) return;
  const last = S.messages[S.messages.length - 1];
  if(!last || last.role !== 'user') return;
  if(!S.cfg.baseUrl || !S.cfg.model){
    toast(t('toast.noEndpoint'));
    openSettings();
    return;
  }
  // Push an empty assistant placeholder before fetching so the streaming
  // delta has a render target and the conversation order stays stable.
  const reply = { id:uid(), role:'assistant', text:'', ts:Date.now() };
  S.messages.push(reply);
  S.busy = true;
  S.error = '';
  renderThread();
  scrollBottom(true);

  const ctrl = new AbortController();
  S.abort = ctrl;
  updateSend();

  try {
    const full = await chat(buildApiMessages(), {
      stream:true,
      signal:ctrl.signal,
      maxTokens:1200,
      onDelta: (t) => { reply.text = t; schedulePaint(); }
    });
    reply.text = String(full || reply.text || '').trim();
    if(!reply.text) throw new Error(t('err.emptyReply'));
  } catch(err){
    if(err && err.name === 'AbortError'){
      // User stopped: keep whatever partial text streamed in; only pop
      // the placeholder if nothing arrived.
      reply.text = String(reply.text || '').trim();
      if(!reply.text) S.messages.pop();
    } else {
      S.error = describeFetchError(err);
      // A failed turn leaves an empty bubble — drop it so retry() works.
      if(!String(reply.text || '').trim()) S.messages.pop();
    }
  } finally {
    // Split off the hidden FOLLOW-UPS block: it drives the suggestion
    // chips and must never render inside the visible reply.
    const parsed = parseReply(reply.text);
    reply.text = parsed.text;
    reply.followUps = parsed.followUps;
    S.busy = false;
    S.abort = null;
    save();
    renderThread();
    scrollBottom(false);
    // If the model skipped the hidden block this turn, fetch the chips
    // separately so they do not disappear after the first reply.
    if(!reply.followUps.length && !S.error) fillFollowUps(reply);
  }
}

async function startLetter(){
  const text = $('#qInput').value.trim();
  if(!text){
    toast(t('toast.emptyLetter'));
    $('#qInput').focus();
    return;
  }
  if(!S.cfg.baseUrl || !S.cfg.model){
    toast(t('toast.noEndpoint'));
    openSettings();
    return;
  }
  if(S.messages.length && !(await confirmDialog({
    title:t('confirm.newTitle'),
    message:t('confirm.newMsg'),
    ok:t('confirm.newOk')
  }))) return;

  S.messages = [];
  S.error = '';
  S.draft = '';
  $('#qInput').value = '';
  save();
  sendMessage(text);
}

function retry(){
  if(S.busy) return;
  const last = S.messages[S.messages.length - 1];
  if(last && last.role === 'assistant' && !last.text.trim()) S.messages.pop();
  if(!S.messages.length || S.messages[S.messages.length - 1].role !== 'user') return;
  S.error = '';
  runTurn();
}

async function newLetter(){
  if(S.busy && S.abort) S.abort.abort();
  if(S.messages.length && !(await confirmDialog({
    title:t('confirm.newTitle'),
    message:t('confirm.newMsg'),
    ok:t('confirm.newOk')
  }))) return;
  S.busy = false;
  S.abort = null;
  S.messages = [];
  S.error = '';
  S.draft = '';
  $('#qInput').value = '';
  save();
  showView('setup');
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */
function applyTheme(){
  const dark = S.theme === 'dark';
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  const meta = $('#themeColor');
  if(meta) meta.setAttribute('content', dark ? '#171014' : '#faf4ec');
  const btn = $('#themeBtn');
  if(btn){
    const label = dark ? t('theme.toLight') : t('theme.toDark');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  }
}

function openSettings(){
  $('#cfgUrl').value = S.cfg.baseUrl || '';
  $('#cfgKey').value = S.cfg.apiKey || '';
  $('#cfgModel').value = S.cfg.model || '';
  $('#cfgTemp').value = S.cfg.temperature == null ? 0.7 : S.cfg.temperature;
  $('#cfgTempVal').textContent = Number($('#cfgTemp').value).toFixed(2);
  $('#cfgVoice').checked = S.cfg.voice !== false;
  $('#cfgKey').type = 'password';
  $('#toggleKey').textContent = t('settings.show');
  $('#modelChips').hidden = true;
  $('#modelChips').innerHTML = '';
  setTest('');
  updateResolved();
  $('#settingsSheet').hidden = false;
  $('#settingsForm').dataset.open = '1';
  setTimeout(() => $('#cfgUrl').focus(), 60);
}

function closeSettings(){
  $('#settingsSheet').hidden = true;
  delete $('#settingsForm').dataset.open;
}

function updateResolved(){
  const raw = $('#cfgUrl').value.trim();
  $('#cfgResolved').textContent = raw ? resolveEndpoint(raw) : '—';
}

function readSettingsForm(){
  let url = $('#cfgUrl').value.trim();
  // Bare hostnames get https:// so users can paste "host/v1" directly.
  if(url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
  return {
    baseUrl: url.replace(/\/+$/, ''),
    apiKey: $('#cfgKey').value.trim(),
    model: $('#cfgModel').value.trim(),
    temperature: Number($('#cfgTemp').value),
    voice: $('#cfgVoice').checked
  };
}

function setTest(msg, kind){
  const el = $('#testResult');
  el.textContent = msg;
  el.className = 'testResult' + (kind ? ' ' + kind : '');
}

async function testConnection(){
  const cfg = readSettingsForm();
  if(!cfg.baseUrl || !cfg.model){ setTest(t('settings.testNeedBoth'), 'bad'); return; }
  setTest(t('settings.testing', { model: cfg.model }));
  try {
    const out = await chat([{ role:'user', content:'Reply with exactly one word: ready' }], { stream:false, cfg, maxTokens:12 });
    setTest(t('settings.connected', { reply: String(out).trim().slice(0, 60) }), 'ok');
  } catch(err){
    setTest(describeFetchError(err), 'bad');
  }
}

async function fetchModels(){
  const cfg = readSettingsForm();
  if(!cfg.baseUrl){ setTest(t('settings.needUrl'), 'bad'); return; }
  const url = resolveEndpoint(cfg.baseUrl).replace(/\/chat\/completions$/i, '') + '/models';
  setTest(t('settings.listing'));
  try {
    const res = await fetch(url, { headers: authHeaders(cfg) });
    if(!res.ok){
      setTest(t('settings.listFail', { status: res.status }), 'bad');
      return;
    }
    const data = await res.json();
    const list = ((data && (data.data || data.models)) || [])
      .map(m => (m && (m.id || m.name)) || '')
      .filter(Boolean)
      .slice(0, 120);
    if(!list.length){ setTest(t('settings.noModelList'), 'bad'); return; }
    const box = $('#modelChips');
    box.hidden = false;
    box.innerHTML = list.map(id => '<button type="button" data-model="' + esc(id) + '">' + esc(id) + '</button>').join('');
    setTest(t('settings.modelsFound', { n: list.length }), 'ok');
  } catch(err){
    setTest(describeFetchError(err), 'bad');
  }
}

/* ------------------------------------------------------------------ *
 * Wiring
 * ------------------------------------------------------------------ */
function wire(){
  $('#setupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    startLetter();
  });

  let draftTimer = 0;
  $('#qInput').addEventListener('input', (e) => {
    S.draft = e.target.value;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(save, 350);
  });

  $('#resumeBtn').addEventListener('click', () => showView('chat'));
  $('#brandHome').addEventListener('click', () => showView(S.messages.length ? 'chat' : 'setup'));

  $('#micSetup').addEventListener('click', () => vStart('setup'));
  $('#micChat').addEventListener('click', () => vStart('chat'));
  $('#recDone').addEventListener('click', vStop);
  $('#recCancel').addEventListener('click', vCancel);

  $('#homeBtn').addEventListener('click', () => showView('setup'));
  $('#newBtn').addEventListener('click', newLetter);

  const form = $('#composerForm');
  const input = $('#chatInput');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if(S.busy) return;
    const text = input.value;
    if(!text.trim()) return;
    input.value = '';
    grow(input);
    updateSend();
    sendMessage(text);
  });

  input.addEventListener('input', updateSend);
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  input.addEventListener('keydown', (e) => {
    // isComposing skips Enter presses that belong to an IME composition.
    if(e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse){
      e.preventDefault();
      if(!$('#sendBtn').disabled) form.requestSubmit();
    }
  });

  $('#stopBtn').addEventListener('click', () => { if(S.abort) S.abort.abort(); });
  $('#retryBtn').addEventListener('click', retry);

  $('#followUps').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-prompt]');
    if(!btn || S.busy) return;
    sendMessage(btn.dataset.prompt);
  });

  $('#themeBtn').addEventListener('click', () => {
    S.theme = S.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    save();
  });
  $('#connectBtn').addEventListener('click', openSettings);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#statusPill').addEventListener('click', openSettings);
  $('#setupSettings').addEventListener('click', openSettings);
  $('#confirmOk').addEventListener('click', () => closeConfirm(true));
  $$('[data-confirm-cancel]').forEach(el => el.addEventListener('click', () => closeConfirm(false)));
  $$('[data-close-settings]').forEach(el => el.addEventListener('click', closeSettings));

  $('#cfgUrl').addEventListener('input', updateResolved);
  $('#cfgTemp').addEventListener('input', (e) => {
    $('#cfgTempVal').textContent = Number(e.target.value).toFixed(2);
  });

  $('#toggleKey').addEventListener('click', () => {
    const key = $('#cfgKey');
    const show = key.type === 'password';
    key.type = show ? 'text' : 'password';
    $('#toggleKey').textContent = show ? t('settings.hide') : t('settings.show');
  });

  $('#testConn').addEventListener('click', testConnection);
  $('#fetchModels').addEventListener('click', fetchModels);

  $('#modelChips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-model]');
    if(!btn) return;
    $('#cfgModel').value = btn.dataset.model;
    setTest(t('settings.modelSet', { model: btn.dataset.model }), 'ok');
  });

  $('#settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const cfg = readSettingsForm();
    if(!cfg.baseUrl){ setTest(t('settings.needBaseUrl'), 'bad'); return; }
    if(!cfg.model){ setTest(t('settings.needModel'), 'bad'); return; }
    S.cfg = cfg;
    save();
    renderHeader();
    setVoiceEnabled(cfg.voice);
    closeSettings();
    toast(t('toast.saved'));
  });

  document.addEventListener('keydown', (e) => {
    if(e.key !== 'Escape') return;
    if(confirmResolve){ closeConfirm(false); return; }
    if(ASR.recording){ vCancel(); return; }
    if($('#settingsForm').dataset.open) closeSettings();
  });

  window.addEventListener('beforeunload', () => {
    if(ASR.stream) ASR.stream.getTracks().forEach(t => t.stop());
  });
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */
load();
applyTheme();
setVoiceEnabled(S.cfg.voice !== false);
wire();
renderHeader();
renderSetup();

if(S.messages.length){
  showView('chat');
  renderThread();
  requestAnimationFrame(() => scrollBottom(true));
} else {
  showView('setup');
}


  /* ---------- Language selector ---------- */
  // Custom dropdown: the button face swaps to a short code on small screens
  // via CSS, while the menu always lists full names. Each language is a
  // separate HTML file, so picking one navigates to it.
  const langSelect = document.getElementById('langSelect');
  if (langSelect) {
    const langBtn = langSelect.querySelector('.lang-btn');
    const langMenu = langSelect.querySelector('.lang-menu');
    const langItems = [...langMenu.querySelectorAll('li')];
    const langFull = langBtn.querySelector('.lang-full');
    const langCode = langBtn.querySelector('.lang-code');
    const curFile = location.pathname.split('/').pop() || 'index.html';
    const markLang = () => {
      langItems.forEach(li => {
        const on = li.dataset.value === curFile;
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) { langFull.textContent = li.dataset.full; langCode.textContent = li.dataset.code; }
      });
    };
    const closeLang = () => { langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); };
    markLang();
    langBtn.addEventListener('click', e => {
      e.stopPropagation();
      const open = langMenu.hidden;
      langMenu.hidden = !open;
      langBtn.setAttribute('aria-expanded', String(open));
    });
    langItems.forEach(li => li.addEventListener('click', () => { location.href = li.dataset.value; }));
    document.addEventListener('click', e => { if (!langSelect.contains(e.target)) closeLang(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLang(); });
  }

  /* ---------- Share ---------- */
  // navigator.share where available (mobile share sheet); otherwise copy
  // the URL and confirm with a toast.
  async function sharePage(){
    const data = { title: document.title, url: location.href };
    try {
      if (navigator.share) { await navigator.share(data); }
      else {
        await navigator.clipboard.writeText(location.href);
        toast(t('nav.copied'));
      }
    } catch (e) {}
  }
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) shareBtn.addEventListener('click', sharePage);
  const footShare = document.getElementById('footShare');
  if (footShare) footShare.addEventListener('click', sharePage);

  /* ---------- Contact dialog ---------- */
  const contactSheet = document.getElementById('contactSheet');
  const contactForm = document.getElementById('contactForm');
  const contactStatus = document.getElementById('contactStatus');
  const cfSend = document.getElementById('cfSend');

  function closeContact(){ if (contactSheet) contactSheet.hidden = true; }
  document.querySelectorAll('[data-contact-open]').forEach(btn => btn.addEventListener('click', () => {
    if (!contactSheet) return;
    contactStatus.hidden = true; contactStatus.textContent = '';
    contactStatus.className = 'cStatus';
    contactSheet.hidden = false;
    const n = document.getElementById('cfName'); if (n) n.focus();
  }));
  document.querySelectorAll('[data-close-contact]').forEach(el => el.addEventListener('click', closeContact));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && contactSheet && !contactSheet.hidden) closeContact(); });

  if (contactForm) contactForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    if (cfSend.disabled) return;
    const status = (msg, ok) => {
      contactStatus.hidden = false;
      contactStatus.textContent = msg;
      contactStatus.className = 'cStatus ' + (ok ? 'ok' : 'err');
    };
    const name = document.getElementById('cfName').value.trim();
    const email = document.getElementById('cfEmail').value.trim();
    const message = document.getElementById('cfMessage').value.trim();
    if (!name) { status(t('contact.errName'), false); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status(t('contact.errEmail'), false); return; }
    if (message.length < 10) { status(t('contact.errMessage'), false); return; }
    cfSend.disabled = true;
    const sendLabel = cfSend.querySelector('span');
    const oldLabel = sendLabel ? sendLabel.textContent : '';
    if (sendLabel) sendLabel.textContent = t('contact.sending');
    try {
      const body = new URLSearchParams({
        name, email, message,
        // Honeypot: bots fill hidden fields, humans never see this input.
        website: document.querySelector('#contactForm [name="website"]').value || ''
      });
      const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        contactForm.reset();
        status(t('contact.success'), true);
        setTimeout(closeContact, 2200);
      } else {
        status(t('contact.error'), false);
      }
    } catch (e) {
      status(t('contact.error'), false);
    } finally {
      cfSend.disabled = false;
      if (sendLabel) sendLabel.textContent = oldLabel;
    }
  });

})();
