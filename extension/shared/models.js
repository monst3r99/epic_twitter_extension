// The models each judge offers, with prices and times for reference. Checked on 26 December 2026.
//
//   price   USD per 1 million tokens [input, output], from each maker's own price page. On a subscription
//           nothing is billed per token: there it only shows how heavy a model is.
//   secs    how long an answer takes, about. Subscriptions: one whole batch (16 posts unless `posts` says so; ChatGPT 8), timed on
//           one PC through the bridge at low effort. API judges: one post, worked out from the speeds
//           Artificial Analysis publishes at the lowest effort it lists.
//   est     true = that subscription time is an estimate, not timed.
//
// Any other model id can be added in Settings ("+ Add model", kept in settings.customModels).

export const MODELS_CHECKED = '26 Dec 2026';

export const MODEL_CATALOGS = {
  'bridge.claude': [
    {
      group: 'Quickest',
      items: [{ id: 'haiku', label: 'Claude Haiku 5.5', price: [0.1, 0.5], secs: 5, posts: 4 }],
    },
    {
      group: 'Stronger, slower',
      items: [
        { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', price: [2, 10], secs: 16 },
        { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', price: [4, 20], secs: 20 },
        { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', price: [8, 40], note: 'Needs paid usage credits on top of the plan.' },
      ],
    },
    {
      group: 'Older',
      items: [
        { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', price: [2, 10] },
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', price: [4, 20] },
        { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', price: [1, 5] },
      ],
    },
  ],

  'bridge.codex': [
    {
      group: 'Quickest',
      items: [
        { id: 'gpt-6-luna', label: 'GPT-6 Luna', price: [0.1, 0.5], secs: 23 },
        { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', price: [1, 5], secs: 22, est: true },
      ],
    },
    {
      group: 'Stronger',
      items: [
        { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', price: [2, 10], secs: 25 },
        { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', price: [8, 40], secs: 26, est: true },
        { id: '', label: 'Your Codex default', note: 'Whatever ~/.codex/config.toml names.' },
      ],
    },
    {
      group: 'Older',
      items: [
        { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', price: [2, 10] },
        { id: 'gpt-6-sol', label: 'GPT-6 Sol', price: [2, 10] },
        { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', price: [8, 40] },
        { id: 'gpt-6-astra', label: 'GPT-6 Astra', price: [10, 50] },
        { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', price: [0.2, 1.2] },
      ],
    },
  ],

  // Google stopped serving this program to personal, Pro and Ultra logins in June 2026.
  'bridge.gemini': [
    {
      group: 'Gemini CLI (company accounts only)',
      items: [
        { id: 'flash', label: 'Flash (the CLI picks the version)' },
        { id: 'pro', label: 'Pro (the CLI picks the version)' },
        { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', price: [0.75, 3.75] },
        { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', price: [0.3, 2.5] },
        { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', price: [1.5, 7.5] },
      ],
    },
  ],

  'bridge.agy': [
    {
      group: 'Quickest',
      items: [
        { id: 'gemini-helium-low', label: 'Gemini Helium, low effort', price: [1.5, 7.5], secs: 12 },
        { id: 'gemini-helium-medium', label: 'Gemini Helium, medium effort', price: [1.5, 7.5], secs: 17, est: true },
      ],
    },
    {
      group: 'Stronger, slower',
      items: [
        { id: 'claude-sonnet-5-5-low', label: 'Claude Sonnet 5.5, low effort', price: [2, 10], secs: 17 },
        { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5, low effort', price: [4, 20], secs: 21 },
        { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen, low effort', price: [1.5, 7.5], secs: 23 },
        { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon, low effort', price: [4, 20], secs: 23 },
        { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon, low effort', price: [3, 15], secs: 29 },
      ],
    },
  ],

  jev: [
    {
      group: 'TypeSafe',
      items: [
        { id: 'jev-latest', label: 'Jev, newest version', price: [0.042, 0], secs: 0.5 },
        { id: 'jev-1.14.0', label: 'Jev 1.14.0 (text and pictures)', price: [0.042, 0], secs: 0.5 },
        { id: 'jev-1.13.0', label: 'Jev 1.13.0 (text only)', price: [0.042, 0], secs: 0.5 },
      ],
    },
  ],

  cfjev: [
    {
      group: 'Cloudflare Workers AI',
      items: [{ id: 'typesafe/jev', label: 'Jev', price: [0.042, 0], secs: 0.5 }],
    },
  ],

  anthropic: [
    {
      group: 'Current',
      items: [
        { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', price: [0.1, 0.5], secs: 5.5 },
        { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', price: [2, 10], secs: 7 },
        { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', price: [4, 20], secs: 9 },
        { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', price: [8, 40], secs: 9 },
      ],
    },
    {
      group: 'Older',
      items: [
        { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', price: [2, 10], secs: 3 },
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', price: [4, 20], secs: 5.5 },
        { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', price: [1, 5] },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', price: [3, 15] },
        { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', price: [5, 25] },
      ],
    },
  ],

  openai: [
    {
      group: 'OpenAI',
      base: 'https://api.openai.com/v1',
      items: [
        { id: 'gpt-6-luna', label: 'GPT-6 Luna', price: [0.1, 0.5], secs: 2.5 },
        { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', price: [1, 5], secs: 4.5 },
        { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', price: [2, 10], secs: 2.5 },
        { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', price: [8, 40], secs: 3.5 },
        { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', price: [0.2, 1.2] },
        { id: 'gpt-5.4-nano', label: 'GPT-5.4 Nano', price: [0.2, 1.25] },
        { id: 'gpt-5.4-mini', label: 'GPT-5.4 Mini', price: [0.75, 4.5] },
      ],
    },
    {
      group: 'Google AI Studio',
      base: 'https://generativelanguage.googleapis.com/v1beta/openai',
      items: [
        { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', price: [0.3, 2.5], secs: 5, note: 'Has a free tier.' },
        { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', price: [0.75, 3.75], secs: 3.5, note: 'Has a free tier. The price doubles on 1 January 2027.' },
        { id: 'gemini-helium', label: 'Gemini Helium', price: [1.5, 7.5], secs: 4, note: 'Has a free tier.' },
        { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', price: [1.5, 7.5], secs: 7, note: 'Has a free tier.' },
        { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', price: [4, 20], secs: 8 },
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon', price: [3, 15], secs: 14 },
        { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', price: [0.25, 1.5], secs: 4.5, note: 'Has a free tier. Google shuts it down on 7 May 2027.' },
      ],
    },
    {
      group: 'Groq',
      base: 'https://api.groq.com/openai/v1',
      items: [
        { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B', price: [0.17, 0.36], secs: 2 },
        { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', price: [0.33, 0.71], secs: 2 },
        { id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B (preview)', price: [0.8, 4] },
      ],
    },
    {
      group: 'xAI Grok',
      base: 'https://api.x.ai/v1',
      items: [
        { id: 'grok-4.20-0309-non-reasoning', label: 'Grok 4.20, no reasoning', price: [1.25, 2.5] },
        { id: 'grok-4.3', label: 'Grok 4.3', price: [1.25, 2.5] },
        { id: 'grok-4.7', label: 'Grok 4.7', price: [2, 6], secs: 13 },
      ],
    },
    {
      group: 'OpenRouter',
      base: 'https://openrouter.ai/api/v1',
      items: [
        { id: 'openai/gpt-6-luna', label: 'GPT-6 Luna', price: [0.1, 0.5], secs: 2.5 },
        { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', price: [0.1, 0.5], secs: 5.5 },
        { id: 'google/gemini-helium', label: 'Gemini Helium', price: [1.5, 7.5], secs: 4 },
        { id: 'google/gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', price: [0.3, 2.5], secs: 5 },
        { id: 'google/gemma-4-26b-a4b-it', label: 'Gemma 4 26B', price: [0.056, 0.169] },
        { id: 'qwen/qwen4-35b-a3b', label: 'Qwen 4 35B', price: [0.02, 0.15] },
        { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', price: [0.02, 0.1], secs: 23, note: 'Time at high effort, the only one published.' },
        { id: 'nvidia/nemotron-3.5-lightning', label: 'Nemotron 3.5 Lightning', price: [0.025, 0.1] },
        { id: 'mistralai/mistral-5-nano', label: 'Mistral 5 Nano', price: [0.042, 0.12] },
        { id: 'z-ai/glm-5.3-flash', label: 'GLM 5.3 Flash', price: [0.075, 0.25] },
        { id: 'minimax/minimax-m3.1-flash', label: 'MiniMax M3.1 Flash', price: [0.075, 0.3] },
        { id: 'qwen/qwen3.8-flash', label: 'Qwen 3.8 Flash', price: [0.15, 0.47] },
        { id: 'moonshotai/kimi-k3.2-flash', label: 'Kimi K3.2 Flash', price: [0.3, 1.2] },
        { id: 'anthropic/claude-sonnet-5.6', label: 'Claude Sonnet 5.6', price: [2, 10], secs: 7 },
        { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', price: [2, 10], secs: 2.5 },
        { id: 'x-ai/grok-4.7', label: 'Grok 4.7', price: [2, 6], secs: 13 },
      ],
    },
  ],
};

export const OPENAI_ENDPOINT_PRESETS = [
  { label: 'OpenAI (api.openai.com)', url: 'https://api.openai.com/v1', defaultModel: 'gpt-6-luna' },
  { label: 'Google AI Studio (free tier)', url: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-3.5-flash-lite' },
  { label: 'Groq (api.groq.com)', url: 'https://api.groq.com/openai/v1', defaultModel: 'openai/gpt-oss-20b' },
  { label: 'xAI Grok (api.x.ai)', url: 'https://api.x.ai/v1', defaultModel: 'grok-4.20-0309-non-reasoning' },
  { label: 'OpenRouter (most models, one key)', url: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-6-luna' },
  { label: 'Ollama (on this PC)', url: 'http://localhost:11434/v1', defaultModel: '' },
  { label: 'LM Studio (on this PC)', url: 'http://localhost:1234/v1', defaultModel: '' },
];

export const ANTHROPIC_MODELS = MODEL_CATALOGS.anthropic.flatMap((g) => g.items);

const sameBase = (g, base) => !g.base || String(base || '').replace(/\/+$/, '').startsWith(g.base);

/** What we know about a model: { id, label, price?, secs?, est?, note? }, or null. `base` = which API, for 'openai'. */
export function modelInfo(cat, id, base = '') {
  for (const g of MODEL_CATALOGS[cat] || []) {
    if (cat === 'openai' && !sameBase(g, base)) continue;
    const m = g.items.find((x) => x.id === id);
    if (m) return m;
  }
  return null;
}

const trim = (n) => String(+n.toFixed(3));
export const priceText = (p) => (Array.isArray(p) ? `$${p[0] >= 0.1 ? p[0].toFixed(2) : trim(p[0])} in / $${p[1] >= 0.1 || !p[1] ? p[1].toFixed(2) : trim(p[1])} out` : '');

/** One line for a model in a list: "Claude Haiku 5.5 · $0.10 in / $0.50 out · ~10 s". */
export function modelLine(item) {
  const bits = [item.label || item.id];
  if (item.price) bits.push(priceText(item.price));
  if (item.secs) bits.push(`~${item.secs} s`);
  return bits.join(' · ');
}

/** The small print under a model list. */
export function modelNote(cat, item) {
  if (!item) return 'Not in the built-in list: no price or time known.';
  const sub = cat.startsWith('bridge.');
  const out = [];
  if (item.price) {
    const per1000 = ((350 * item.price[0] + 60 * item.price[1]) / 1e6) * 1000;
    out.push(sub ? `API price per 1M tokens, for reference: ${priceText(item.price)}. Your plan isn't billed per token.` : `${priceText(item.price)} per 1M tokens: about $${per1000 >= 1 ? per1000.toFixed(2) : trim(per1000)} per 1,000 posts.`);
  }
  if (item.secs) {
    out.push(
      sub
        ? `About ${item.secs} s for a batch of ${item.posts || (cat === 'bridge.codex' ? 8 : 16)} posts at low effort (${item.est ? 'estimated' : 'timed on this PC'}).`
        : `About ${item.secs} s per post (estimated from published speeds).`,
    );
  } else out.push('No time known yet.');
  if (item.note) out.push(item.note);
  return out.join(' ');
}
