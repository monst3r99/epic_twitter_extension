import { JUDGE_NAMES } from '../shared/settings.js';
// Judge backends. Each takes a job { post, text, filters } and returns
// { scores: {filterId: P(yes)}, usage: {input, output}, model, reason }.
//
//  jev        TypeSafe Jev (what max's post uses): a non-LLM "decision model". One request asks every
//             filter question as a yes/no ("noul") question and returns a calibrated probability each.
//  cfjev      the same model through Cloudflare Workers AI, if you can't get a TypeSafe key.
//  anthropic  Claude via the Messages API with structured outputs.
//  openai     any OpenAI-compatible endpoint: OpenAI, OpenRouter, Gemini, Groq, Ollama, LM Studio...
//
// Plain fetch on purpose: the extension has no build step, so it can't bundle an SDK.
// The service worker has host permissions for these APIs, so CORS doesn't apply.

import { thumbsFor, pictureLinks, pictureTokens, imageOpts } from './thumbs.js';
import { clamp01, estimateTokens } from '../shared/util.js';

// The fixed instructions the bridge wraps around every batch (bridge/server.ps1, Build-BatchPrompt).
const BRIDGE_PROMPT_TOKENS = 150;
import { ANTHROPIC_MODELS, modelInfo } from '../shared/models.js';
import { ensureBridge } from './autostart.js';
export { ANTHROPIC_MODELS };

const ANTHROPIC_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export class JudgeError extends Error {
  /** kind: auth | rate | server | bad | network | refusal */
  constructor(message, kind = 'bad', retryAfterMs = 0) {
    super(message);
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

const trimSlash = (u) => String(u || '').replace(/\/+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpError(name, res) {
  let body = '';
  try {
    body = (await res.text()).slice(0, 300);
  } catch {}
  const kind = res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? 'rate' : res.status >= 500 ? 'server' : 'bad';
  const ra = Number(res.headers.get('retry-after'));
  const retry = Number.isFinite(ra) && ra > 0 ? ra * 1000 : kind === 'rate' ? 30000 : 0;
  return new JudgeError(`${name} HTTP ${res.status}${body ? ': ' + body : ''}`, kind, retry);
}

async function request(url, init, timeoutMs = 20000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch (e) {
    throw new JudgeError(e && e.name === 'AbortError' ? `${new URL(url).host} timed out` : `network error: ${e && e.message}`, 'network');
  } finally {
    clearTimeout(timer);
  }
}

const postJson = (url, headers, body, timeoutMs) => request(url, { method: 'POST', headers, body: JSON.stringify(body) }, timeoutMs);

// ---------- images ----------

/** Shrunk pictures as base64 (see thumbs.js: one small download each, shrunk locally, remembered). */
async function loadImages(post, s) {
  return thumbsFor(post, s); // [{ b64, mime, w, h, … }]
}

// ---------- Jev ----------

function examplesBlock(s) {
  const snap = Array.isArray(s?.learning?.snapshot) ? s.learning.snapshot : [];
  if (!snap.length) return '';
  const named = s?.context?.includeHandle !== false;
  const lines = snap.map((x) => `- ${x.slop ? 'SLOP (filter)' : 'NOT SLOP (keep)'}: ${named && x.handle ? `@${x.handle}: ` : ''}"${x.text}"`);
  return `Reader's own labelled examples (calibrate to these preferences):\n${lines.join('\n')}`;
}

async function jevBody(job, model, sendImages, s) {
  const questions = {};
  for (const f of job.filters) questions[f.id] = { type: 'noul', instructions: f.question };
  const headers = { 'Content-Type': 'application/json' };
  const ex = examplesBlock(s);
  const baseState = ex ? `${ex}\n\nPost to judge:\n${job.text}` : job.text;
  const body = { model, state: baseState, questions };
  if (sendImages) {
    const imgs = await loadImages(job.post, s);
    if (imgs.length) {
      body.assets = {};
      const keys = imgs.map((_, i) => `[[image_${i + 1}]]`);
      imgs.forEach((t, i) => (body.assets[keys[i]] = { type: 'image', format: t.mime === 'image/png' ? 'png' : t.mime === 'image/webp' ? 'webp' : 'jpg', data_base64: t.b64 }));
      body.state = `${baseState}\nImages: ${keys.join(' ')}`;
      headers['TypeSafe-Danger-Zone-Images'] = 'true';
    }
  }
  return { body, headers };
}

function parseJev(j, job, fallbackModel) {
  const root = j && j.answers ? j : j && j.result && j.result.answers ? j.result : null; // Cloudflare may wrap in {result}
  if (!root) throw new JudgeError('Jev returned no answers: ' + JSON.stringify(j).slice(0, 200), 'bad');
  const scores = {};
  for (const f of job.filters) {
    const a = root.answers[f.id];
    if (a && typeof a.noul === 'number') scores[f.id] = clamp01(a.noul);
  }
  if (!Object.keys(scores).length) throw new JudgeError('Jev answered none of the questions', 'bad');
  return {
    scores,
    usage: { input: root.usage?.input_tokens || 0, output: root.usage?.output_tokens || 0 },
    model: root.model || fallbackModel,
    reason: '',
  };
}

async function jev(s, job) {
  const c = s.jev;
  if (!c.apiKey) throw new JudgeError('No Jev API key yet: add one in Feed Firewall settings.', 'auth');
  const model = c.model || 'jev-latest';
  const { body, headers } = await jevBody(job, model, imageOpts(s).on, s);
  headers.Authorization = `Bearer ${c.apiKey}`;
  const res = await postJson(`${trimSlash(c.baseUrl || 'https://api.typesafe.ai')}/v1/systemone`, headers, body);
  if (!res.ok) throw await httpError('Jev', res);
  return parseJev(await res.json(), job, model);
}

async function cfjev(s, job) {
  const c = s.cfjev;
  if (!c.accountId || !c.apiToken) throw new JudgeError('Add your Cloudflare account ID and API token in Feed Firewall settings.', 'auth');
  const model = c.model || 'typesafe/jev';
  const { body, headers } = await jevBody(job, model, false, s);
  headers.Authorization = `Bearer ${c.apiToken}`;
  const url = `${trimSlash(c.baseUrl || 'https://api.cloudflare.com')}/client/v4/accounts/${encodeURIComponent(c.accountId)}/ai/run`;
  const res = await postJson(url, headers, { model, input: { state: body.state, questions: body.questions } });
  if (!res.ok) throw await httpError('Cloudflare', res);
  return parseJev(await res.json(), job, model);
}

// ---------- chat models ----------

export const CHAT_SYSTEM =
  "You are the judge for one person's social media feed filter. You get one post, with some facts about its author, " +
  'and a list of yes/no questions the person wrote. For each question, give the probability from 0 to 1 that the honest ' +
  'answer is YES for this post. Judge only what the post and its context show. If a question clearly does not apply, ' +
  'give a low number; if you are unsure, stay near 0.5. Reply with JSON only, in this shape: ' +
  '{"scores": {"<question id>": <probability>}, "reason": "<one short sentence>"}';

export function chatUserText(job, s) {
  const qs = job.filters.map((f) => `[${f.id}] ${f.question}`).join('\n');
  const ex = examplesBlock(s);
  return `Questions:\n${qs}${ex ? `\n\n${ex}` : ''}\n\nThe post:\n${job.text}`;
}

function parseJsonLoose(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {}
  const m = String(text).match(/\{[\s\S]*\}/);
  if (m) {
    try {
      return JSON.parse(m[0]);
    } catch {}
  }
  return null;
}

function scoresFrom(parsed, filters, who) {
  const src = parsed && typeof parsed.scores === 'object' && parsed.scores ? parsed.scores : parsed;
  const scores = {};
  for (const f of filters) {
    let v = src ? src[f.id] : undefined;
    if (typeof v === 'string') v = parseFloat(v);
    if (typeof v === 'boolean') v = v ? 1 : 0;
    if (Number.isFinite(v)) scores[f.id] = clamp01(v > 1 && v <= 100 ? v / 100 : v);
  }
  if (!Object.keys(scores).length) throw new JudgeError(`${who} reply had no usable scores`, 'bad');
  return scores;
}

/** Claude 5-family models that accept server-side refusal fallbacks. */
const wantsFallbacks = (model) => /^claude-(opus-5-[56]|opus-5|sonnet-5-[56]|fable-5-[12])$/.test(model);

async function anthropic(s, job) {
  const c = s.anthropic;
  if (!c.apiKey) throw new JudgeError('No Anthropic API key yet: add one in Feed Firewall settings.', 'auth');
  const model = c.model || 'claude-haiku-5-5';
  const url = `${trimSlash(c.baseUrl || 'https://api.anthropic.com')}/v1/messages`;
  const props = {};
  for (const f of job.filters) props[f.id] = { type: 'number' };
  const schema = {
    type: 'object',
    properties: {
      scores: { type: 'object', properties: props, required: job.filters.map((f) => f.id), additionalProperties: false },
      reason: { type: 'string' },
    },
    required: ['scores', 'reason'],
    additionalProperties: false,
  };
  const content = [];
  if (imageOpts(s).on) {
    // "link": Anthropic downloads the picture itself (nothing downloaded here). Otherwise: shrunk locally.
    const b64s = imageOpts(s).via === 'link' ? [] : await loadImages(job.post, s);
    if (b64s.length) {
      for (const t of b64s) content.push({ type: 'image', source: { type: 'base64', media_type: t.mime || 'image/jpeg', data: t.b64 } });
    } else {
      for (const u of pictureLinks(job.post, s)) content.push({ type: 'image', source: { type: 'url', url: u } });
    }
  }
  content.push({ type: 'text', text: chatUserText(job, s) });

  const headers = {
    'content-type': 'application/json',
    'x-api-key': c.apiKey,
    'anthropic-version': '2026-10-21',
    // Required for calls that carry an Origin header, which extension requests do.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  const effort = ANTHROPIC_EFFORTS.includes(c.effort) ? c.effort : 'low';
  const body = {
    model,
    max_tokens: 4096, // most models think first, and that counts too
    system: CHAT_SYSTEM,
    messages: [{ role: 'user', content }],
    output_config: { effort, format: { type: 'json_schema', schema } },
  };
  // Classification doesn't need deliberation: switch thinking off where the model allows it.
  if (model === 'claude-haiku-5-5') body.thinking = { type: 'disabled' };
  else if (model === 'claude-sonnet-5-5') body.thinking = { type: 'between_tools' };
  if (s.sampling?.useTemperature && (!body.thinking || body.thinking.type === 'disabled')) {
    body.temperature = Math.max(0, Math.min(1, Number(s.sampling.temperature) || 0));
  }
  if (wantsFallbacks(model)) {
    // If a safety classifier declines, the API re-runs the request on a fallback model in the same call.
    body.fallbacks = 'default';
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  }

  let res = await postJson(url, headers, body, 30000);
  // Older or custom models may reject the optional fields: retry plainer, twice at most.
  for (let attempt = 0; attempt < 2 && res.status === 400; attempt++) {
    const msg = await res.clone().text();
    if (attempt === 0 && /thinking|fallback|effort|beta|temperature/i.test(msg)) {
      delete body.thinking;
      delete body.fallbacks;
      delete body.temperature;
      delete headers['anthropic-beta'];
      body.output_config = { format: body.output_config.format };
    } else if (/output_config|format|schema/i.test(msg)) {
      delete body.output_config;
    } else break;
    res = await postJson(url, headers, body, 30000);
  }
  if (!res.ok) throw await httpError('Anthropic', res);
  const j = await res.json();
  if (j.stop_reason === 'refusal') throw new JudgeError('Claude declined to judge this post', 'refusal');
  const text = (j.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const parsed = parseJsonLoose(text);
  return {
    scores: scoresFrom(parsed, job.filters, 'Claude'),
    usage: { input: j.usage?.input_tokens || 0, output: j.usage?.output_tokens || 0 },
    model: j.model || model,
    reason: (parsed && typeof parsed.reason === 'string' && parsed.reason.slice(0, 200)) || '',
  };
}

async function openai(s, job) {
  const c = s.openai;
  const base = trimSlash(c.baseUrl || 'https://api.openai.com/v1');
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(base);
  if (!c.apiKey && !isLocal) throw new JudgeError('No API key yet: add one in Feed Firewall settings.', 'auth');
  if (!c.model) throw new JudgeError('Pick a model name in Feed Firewall settings.', 'auth');
  let extra = {};
  if (String(c.extraBody || '').trim()) {
    try {
      extra = JSON.parse(c.extraBody);
    } catch {
      throw new JudgeError('"Extra request JSON" in settings is not valid JSON', 'auth');
    }
  }
  const userText = chatUserText(job, s);
  let imgs = [];
  if (imageOpts(s).on) {
    // "link": the API downloads the picture itself. Otherwise: shrunk locally and sent inline.
    imgs = imageOpts(s).via === 'link' ? pictureLinks(job.post, s) : (await loadImages(job.post, s)).map((t) => `data:${t.mime || 'image/jpeg'};base64,${t.b64}`);
  }
  const userContent = imgs.length
    ? [...imgs.map((u) => ({ type: 'image_url', image_url: { url: u } })), { type: 'text', text: userText }]
    : userText;
  const body = {
    model: c.model,
    messages: [
      { role: 'system', content: CHAT_SYSTEM },
      { role: 'user', content: userContent },
    ],
    response_format: { type: 'json_object' },
    ...(c.reasoningEffort ? { reasoning_effort: String(c.reasoningEffort) } : {}),
    ...(s.sampling?.useTemperature && !('temperature' in extra) ? { temperature: Math.max(0, Math.min(1, Number(s.sampling.temperature) || 0)) } : {}),
    ...extra,
  };
  const headers = { 'Content-Type': 'application/json' };
  if (c.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
  if (/openrouter\.ai/.test(base)) headers['X-Title'] = 'Feed Firewall';
  const url = `${base}/chat/completions`;
  let res = await postJson(url, headers, body, 45000);
  // Some servers reject optional fields: drop them one at a time and retry.
  for (let attempt = 0; attempt < 2 && res.status === 400; attempt++) {
    const msg = await res.clone().text();
    if (body.response_format && /response_format|json_object|json mode/i.test(msg)) delete body.response_format;
    else if ('reasoning_effort' in body && !('reasoning_effort' in extra) && /reasoning/i.test(msg)) delete body.reasoning_effort;
    else if ('temperature' in body && !('temperature' in extra) && /temperature/i.test(msg)) delete body.temperature;
    else break;
    res = await postJson(url, headers, body, 45000);
  }
  if (!res.ok) throw await httpError('API', res);
  const j = await res.json();
  if (j.error) throw new JudgeError(`API error: ${j.error.message || JSON.stringify(j.error).slice(0, 200)}`, 'server');
  let content = j.choices?.[0]?.message?.content;
  if (Array.isArray(content)) content = content.map((p) => p.text || '').join('');
  const parsed = parseJsonLoose(content);
  return {
    scores: scoresFrom(parsed, job.filters, 'The model'),
    usage: { input: j.usage?.prompt_tokens || 0, output: j.usage?.completion_tokens || 0 },
    model: j.model || c.model,
    reason: (parsed && typeof parsed.reason === 'string' && parsed.reason.slice(0, 200)) || '',
  };
}

// ---------- local subscription-auth bridge ----------

async function bridgeBatch(s, jobs, filters) {
  const c = s.bridge || {};
  const base = trimSlash(c.baseUrl || 'http://localhost:4310');
  const body = {
    provider: c.provider || 'auto',
    claudeModel: c.claudeModel || 'haiku',
    claudeEffort: c.claudeEffort || '',
    codexModel: c.codexModel || '',
    codexEffort: c.codexEffort || 'low',
    codexFast: !!c.codexFast,
    geminiModel: c.geminiModel || 'flash',
    agyModel: c.agyModel || 'gemini-helium-low',
    // The bridge never switches by itself: the extension asks the backup model (which needn't be a subscription).
    failover: false,
    limitMode: 'off',
    exclude: Array.isArray(c.neverUse) ? c.neverUse.filter((x) => ['claude', 'codex', 'agy', 'gemini'].includes(x)) : [],
    examples: (Array.isArray(s.learning?.snapshot) ? s.learning.snapshot : []).map((x) => (s.context?.includeHandle === false ? { ...x, handle: '' } : x)),
    filters: filters.map((f) => ({ id: f.id, question: f.question })),
    posts: jobs.map((j) => ({ id: j.post.id, text: j.text })),
  };
  // Pictures (only Claude and ChatGPT logins can see them).
  let pictureTok = 0;
  if (imageOpts(s).on) {
    body.images = [];
    const all = await Promise.all(jobs.map((j) => thumbsFor(j.post, s))); // all posts' pictures at once
    for (let i = 0; i < jobs.length; i++) {
      const thumbs = all[i];
      if (!thumbs.length) continue;
      const keys = thumbs.map((t) => {
        const key = `img ${body.images.length + 1}`;
        body.images.push({ key, post: jobs[i].post.id, kind: t.kind, mime: t.mime, data: t.b64 });
        pictureTok += pictureTokens(t);
        return `[${key}: ${t.kind}]`;
      });
      body.posts[i].text += `\nPictures attached: ${keys.join(' ')}`;
    }
    if (!body.images.length) delete body.images;
  }
  // The bridge can only guess (characters / 4); estimate what we send the way a GPT-style tokenizer would.
  const sentTokens =
    BRIDGE_PROMPT_TOKENS +
    pictureTok +
    estimateTokens(
      [
        ...body.filters.map((f) => `[${f.id}] ${f.question}`),
        ...body.examples.map((x) => `- ${x.slop ? 'SLOP (filter)' : 'NOT SLOP (keep)'}: ${x.handle ? `@${x.handle}: ` : ''}"${x.text}"`),
        ...body.posts.map((p) => `=== POST ${p.id} ===\n${p.text}\n`),
      ].join('\n'),
    );
  const call = () => postJson(`${base}/v1/judge-batch`, { 'Content-Type': 'application/json' }, body, 70000);
  let res;
  try {
    res = await call();
  } catch (e) {
    // Not running: start it (if auto-start is allowed) and try once more.
    const started = await ensureBridge(s, { reason: 'judge' }).catch(() => null);
    if (started && started.ok) {
      try {
        res = await call();
      } catch (e2) {
        e = e2;
      }
    }
    if (!res) {
      const msg =
        started && started.error
          ? `Subscription Bridge: ${started.error}`
          : s.bridge?.autoStart === false
            ? "Subscription Bridge isn't running. Auto-start is off in settings: click Start bridge, or run start-bridge.cmd."
            : `Subscription Bridge not reachable at ${base}: click Start bridge, or run start-bridge.cmd. (${e.message})`;
      throw new JudgeError(msg, 'network');
    }
  }
  if (res.status === 429) {
    // The subscription is at its usage limit until it resets.
    let lj = {};
    try {
      lj = await res.json();
    } catch {}
    const lim = lj.limited || {};
    const until = Number(lim.until) || 0;
    const name = JUDGE_NAMES[lim.provider] || lim.provider || 'Your subscription';
    const when = until ? ` until about ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    const err = new JudgeError(
      `${name} hit its usage limit${when}. Judging is paused: switch on "Run backup model" in the notice by the ⛨ on X, or in Settings › AI Judge.`,
      'rate',
      Math.min(10 * 60000, Math.max(60000, until - Date.now())),
    );
    err.limit = { provider: lim.provider || '', until, mode: 'ask' };
    throw err;
  }
  if (!res.ok) throw await httpError('Subscription Bridge', res);
  const j = await res.json();
  const map = (j && j.scoresByPost) || {};
  const scoresByPost = {};
  for (const job of jobs) {
    const raw = map[job.post.id] || {};
    const ps = {};
    for (const f of filters) {
      let v = raw[f.id];
      if (typeof v === 'string') v = parseFloat(v);
      if (typeof v === 'boolean') v = v ? 1 : 0;
      if (Number.isFinite(v)) ps[f.id] = clamp01(v > 1 && v <= 100 ? v / 100 : v);
    }
    scoresByPost[job.post.id] = ps;
  }
  return {
    scoresByPost,
    // Claude's login reports real counts (incl. its own instructions); the others are estimated here.
    usage: j.usage?.real
      ? { input: j.usage.input || 0, output: j.usage.output || 0 }
      : { input: sentTokens || j.usage?.input || 0, output: j.usage?.output || 0, estimated: true },
    model: j.model || `bridge:${c.provider || 'auto'}`,
    reason: '',
  };
}

async function bridge(s, job) {
  const r = await bridgeBatch(s, [job], job.filters);
  const scores = r.scoresByPost[job.post.id] || {};
  if (!Object.keys(scores).length) throw new JudgeError('Subscription Bridge returned no usable scores', 'bad');
  return { scores, usage: r.usage, model: r.model, reason: r.reason };
}

const BACKENDS = { bridge, jev, cfjev, anthropic, openai };

export const supportsBatch = (s) => s.backend === 'bridge';

/**
 * Posts per call, unless you set a number. Claude: 4. Timed with Haiku on 64 real posts: small calls side by side answer in
 * under half the time of one call with 16, and agree a little more often with a stronger model. ChatGPT: 8 (16 took it
 * about 40 s, 8 about 23 s).
 */
const BATCH = { claude: 4, auto: 4, codex: 8 };
export function batchSizeFor(s) {
  const p = s.bridge?.provider || 'auto';
  const own = Number(s.bridge?.batchSize) || 0;
  return Math.max(1, Math.min(p === 'codex' ? 8 : 30, own || BATCH[p] || 16));
}
/** Calls at the same time. A screenful (32 posts) with Claude: 5.4 s with 8 at once, 8.8 s with 6. */
export const callsAtOnce = (s) => {
  const auto = !supportsBatch(s) ? 6 : ['claude', 'auto'].includes(s.bridge?.provider || 'auto') ? 8 : 4;
  return Math.max(1, Math.min(!supportsBatch(s) ? 16 : auto, Number(s.concurrency) || auto));
};

/** Judge several posts with any judge: { scoresByPost, usage, model, reason }. */
export async function scoreMany(s, jobs, filters) {
  if (supportsBatch(s)) {
    const size = batchSizeFor(s);
    if (jobs.length <= size) return bridgeBatch(s, jobs, filters);
    const parts = [];
    for (let i = 0; i < jobs.length; i += size) parts.push(bridgeBatch(s, jobs.slice(i, i + size), filters));
    return joined(await Promise.all(parts));
  }
  // These judges take one post per call: a few at a time. One failed post doesn't lose the others.
  const queue = [...jobs];
  const done = [];
  let failed = null;
  const worker = async () => {
    while (queue.length && !(failed && ['auth', 'rate'].includes(failed.kind))) {
      const job = queue.shift();
      try {
        const r = await score(s, { ...job, filters });
        done.push({ ...r, scoresByPost: { [job.post.id]: r.scores } });
      } catch (e) {
        failed = e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, jobs.length) }, worker));
  if (!done.length) throw failed || new JudgeError('No answer from the judge', 'bad');
  return joined(done);
}
function joined(rs) {
  return {
    scoresByPost: Object.assign({}, ...rs.map((r) => r.scoresByPost)),
    usage: { input: rs.reduce((n, r) => n + (r.usage?.input || 0), 0), output: rs.reduce((n, r) => n + (r.usage?.output || 0), 0) },
    model: rs[0].model,
    reason: rs.length === 1 ? rs[0].reason || '' : '',
  };
}

export async function score(s, job) {
  const fn = BACKENDS[s.backend];
  if (!fn) throw new JudgeError('No judge selected', 'auth');
  return fn(s, job);
}

// ---------- Pangram (optional AI-written-text detector) ----------

export async function pangram(s, text) {
  const c = s.pangram;
  if (!c.apiKey) throw new JudgeError('No Pangram API key', 'auth');
  const base = trimSlash(c.baseUrl || 'https://text.external-api.pangram.com');
  const headers = { 'Content-Type': 'application/json', 'x-api-key': c.apiKey };
  const res = await postJson(`${base}/task`, headers, { text, model: c.model || 'pangram-4' });
  if (!res.ok) throw await httpError('Pangram', res);
  const { task_id: taskId } = await res.json();
  if (!taskId) throw new JudgeError('Pangram returned no task id', 'bad');
  const deadline = Date.now() + 20000;
  let wait = 400;
  while (Date.now() < deadline) {
    await sleep(wait);
    wait = Math.min(wait * 1.5, 2000);
    const r = await request(`${base}/task/${encodeURIComponent(taskId)}`, { headers: { 'x-api-key': c.apiKey } }, 10000);
    if (!r.ok) throw await httpError('Pangram', r);
    const j = await r.json();
    if (j.stage === 'STAGE_SUCCESS') {
      return {
        p: clamp01(Number(j.fraction_ai) || 0),
        assisted: clamp01(Number(j.fraction_ai_assisted) || 0),
        label: j.prediction_short || j.headline || '',
      };
    }
    if (j.stage === 'STAGE_FAILED') throw new JudgeError('Pangram could not score this text', 'bad');
  }
  throw new JudgeError('Pangram timed out', 'network');
}

// ---------- prices (USD per 1M tokens: [input, output]) ----------

const JEV_PRICE = [0.042, 0];

export function costOf(s, res) {
  const u = res.usage || { input: 0, output: 0 };
  const per = ([i, o]) => (u.input * i + u.output * o) / 1e6;
  switch (s.backend) {
    case 'bridge':
      return 0;
    case 'jev':
    case 'cfjev':
      return per(JEV_PRICE);
    case 'anthropic': {
      const m = ANTHROPIC_MODELS.find((x) => x.id === s.anthropic.model);
      return m ? per(m.price) : 0;
    }
    case 'openai': {
      const own = [+s.openai.inPerM || 0, +s.openai.outPerM || 0];
      return per(own[0] || own[1] ? own : modelInfo('openai', s.openai.model, s.openai.baseUrl)?.price || [0, 0]);
    }
    default:
      return 0;
  }
}
