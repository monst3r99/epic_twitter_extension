// Settings: defaults, load/save, migrations, and the slice the page script needs.
// Used by the service worker, popup, and settings page (all have chrome.storage).

import { hash } from './util.js';

export const SETTINGS_KEY = 'settings';

/** Starter filters. Each is one yes/no question the judge answers with a probability. */
export const FILTER_PRESETS = [
  {
    id: 'f_slop',
    name: 'Engagement slop',
    enabled: true,
    threshold: 0.6,
    action: 'hide',
    question:
      'Would most thoughtful readers call this engagement bait: recycled viral video or meme content, staged drama, ' +
      'fights, pranks, thirst traps, gossip about celebrities or streamers, or clips ripped from TV and films, ' +
      'instead of someone saying something of their own (an opinion, a project, news, an explanation or an idea)?',
  },
  {
    id: 'f_rage',
    name: 'Rage bait',
    enabled: false,
    threshold: 0.7,
    action: 'hide',
    question:
      "Is this post built mainly to make people angry (dunking on an out-group, culture-war provocation, " +
      "'they hate you' framing, outrage headlines) rather than to inform or discuss?",
  },
  {
    id: 'f_aifiller',
    name: 'AI filler',
    enabled: false,
    threshold: 0.7,
    action: 'hide',
    question:
      "Does this read like generic AI-generated filler: LLM-style listicles, empty motivational or 'here is what nobody " +
      "tells you' threads, AI images posted as bait, or copy-paste AI replies?",
  },
  {
    id: 'f_shill',
    name: 'Shilling and scams',
    enabled: false,
    threshold: 0.7,
    action: 'hide',
    question:
      "Is this promoting a coin or token, trading signals, a giveaway, a paid course, or a get-rich-quick or 'DM me' offer?",
  },
  {
    id: 'f_brand',
    name: 'Brand marketing',
    enabled: false,
    threshold: 0.7,
    action: 'collapse',
    question:
      'Is this marketing from an established company, product or brand (an official account like Opera GX, a game studio, ' +
      "an app, a retailer or a media company): product promotion, a brand joining a meme or trend, 'tag a friend' or reply-bait " +
      'written by a social media team, rather than a person sharing something of their own?',
  },
  {
    id: 'f_race',
    name: 'Race-war bait',
    enabled: false,
    threshold: 0.7,
    action: 'hide',
    question:
      'Does this stir up conflict between races or ethnic groups: blaming or mocking a whole race, "us versus them" ' +
      'race framing, crime clips posted to stoke racial anger, or race-war and replacement talk, rather than ' +
      'reporting or discussing an issue fairly?',
  },
  {
    id: 'f_porn',
    name: 'Porn and sexual content',
    enabled: false,
    threshold: 0.6,
    action: 'hide',
    question:
      'Is this pornographic or sexual content: nudity, explicit or suggestive sexual images or videos, OnlyFans or ' +
      'adult-site promotion, "link in bio" adult bait, or sexual roleplay text? (Most reliable with Pictures switched on.)',
  },
  {
    id: 'f_celeb',
    name: 'Celebrity news',
    enabled: false,
    threshold: 0.7,
    action: 'collapse',
    question:
      'Is this mainly about celebrities, influencers or streamers: gossip, relationships, red-carpet or paparazzi ' +
      'content, fan-account hype or drama about famous people, rather than their actual work being discussed?',
  },
  {
    id: 'f_replyfarm',
    name: 'Reply farming',
    enabled: false,
    threshold: 0.75,
    action: 'collapse',
    question:
      'Is this a low-value reply: one-word agreement, emoji spam, flattery, self-promotion, or a generic reply that could ' +
      'be pasted under any post?',
  },
  {
    id: 'f_crypto',
    name: 'Crypto and trading talk',
    enabled: false,
    threshold: 0.6,
    action: 'hide',
    question:
      'Is this mainly about cryptocurrency, memecoins, NFTs, trading or betting: price talk, charts, "$TICKER" posts, coin ' +
      'communities and their in-jokes, market news, or wins, losses and scams among traders, even when nothing is being ' +
      'sold? (Ordinary business or economy news does not count.)',
  },
  {
    id: 'f_memes',
    name: 'Memes and shitposts',
    enabled: false,
    threshold: 0.7,
    action: 'collapse',
    question:
      'Is the main point of this post to be funny, absurd or ironic: a meme, a joke, a shitpost, a reaction picture, a "how it ' +
      'feels" or "POV" clip, an out-of-context picture or video with a jokey caption, a parody, or a recycled joke format? ' +
      '(Showing real work, news, a real question, or a genuine opinion or complaint that is only worded with sarcasm does not count.)',
  },
  {
    id: 'f_bait',
    name: 'Bait questions and one-liners',
    enabled: false,
    threshold: 0.5,
    action: 'collapse',
    question:
      'Is this a throwaway post made to collect likes or replies: a generic question to the crowd ("what is a skill everyone ' +
      'should learn?"), a "name one thing" or "unpopular opinion" prompt, a one-line piece of vague wisdom about life, work or ' +
      'success, or a bold claim or prediction stated with no reason, detail or evidence? (A real question about a specific ' +
      'problem, a joke, news, or a point the author explains does not count.)',
  },
  {
    id: 'f_aidrama',
    name: 'AI company drama',
    enabled: false,
    threshold: 0.6,
    action: 'collapse',
    question:
      'Is this mainly drama or tribalism about AI companies (any of them) or the people who run or work at them: outrage, ' +
      'boycotts and cancelled subscriptions, mocking a lab or its boss, or fan wars over whose lab or model is better? (Plain ' +
      'news, reasoned criticism, arguments for or against AI in general, and posts about using, testing or explaining the ' +
      'technology do not count.)',
  },
];

/** Default engagement-bait phrases (unified from xrev's counterfeed into Free Rules). */
export const BAIT_PHRASE_DEFAULTS = [
  'like if',
  'rt if',
  'retweet if',
  'repost if',
  'follow for more',
  'follow me for more',
  'tag a friend',
  'tag someone',
  'comment below',
  'unpopular opinion',
  'nobody is talking about',
  "you won't believe",
  'bookmark this',
  'agree?',
  'thoughts?',
  'yes or no?',
  'breaking:',
];

/** Timelines (X GraphQL operation names) the firewall can filter. */
export const SCOPES = {
  HomeTimeline: 'Home: For you',
  HomeLatestTimeline: 'Home: Following',
  TweetDetail: 'Replies under a post',
  SearchTimeline: 'Search',
  GenericTimelineById: 'Explore and topic timelines',
  ListLatestTweetsTimeline: 'Lists',
  CommunityTweetsTimeline: 'Communities',
  UserTweets: 'Profiles: posts',
  UserTweetsAndReplies: 'Profiles: replies',
  UserMedia: 'Profiles: media',
  Likes: 'Profiles: likes',
  Bookmarks: 'Bookmarks',
};

export const ALL_OPS = Object.keys(SCOPES);

export const DEFAULTS = {
  schema: 10,
  agreed: true, // has the person agreed to the first-start screen? A new install starts with false (withDefaults): everything stays off
  allOn: true, // master switch for everything: Judge, xrev and Post logger
  enabled: true, // the judge: AI filters and free rules
  backend: 'bridge', // 'bridge' | 'jev' | 'cfjev' | 'anthropic' | 'openai' | 'none'
  bridge: {
    baseUrl: 'http://localhost:4310',
    provider: 'auto', // 'auto' | 'claude' | 'codex' | 'gemini' | 'agy'
    claudeModel: 'haiku',
    claudeEffort: '', // '' = Claude Code's own default | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    codexModel: '',
    codexEffort: 'low',
    codexFast: false,
    geminiModel: 'flash',
    agyModel: 'gemini-helium-low',
    batchSize: 0, // posts per request; 0 = automatic quickest per model
    limitNotice: true,
    neverUse: [],
    autoStart: true,
    idleStopMin: 0,
  },
  // Run backup model: another model judges while the main judge is at its usage limit or not answering.
  backup: {
    on: false,
    judge: 'auto', // 'auto' | 'claude' | 'codex' | 'agy' | 'gemini' | 'jev' | 'cfjev' | 'anthropic' | 'openai'
    model: '',
    effort: 'low',
    baseUrl: '',
    apiKey: '',
    answer: null, // { until, run }
  },
  customModels: {}, // catalogKey -> [{ id, label }]
  modules: {
    xrev: true,
    grabber: true,
    cfFirst: true, // keep hook compatibility for xrev pre-filter when active
    logFiltered: true, // log removed posts too, tagged with who caught them & why
  },
  jev: { apiKey: '', model: 'jev-latest', baseUrl: 'https://api.typesafe.ai', sendImages: false },
  cfjev: { accountId: '', apiToken: '', model: 'typesafe/jev', baseUrl: 'https://api.cloudflare.com' },
  anthropic: { apiKey: '', model: 'claude-haiku-5-5', baseUrl: 'https://api.anthropic.com', sendImages: false, effort: 'low' },
  openai: {
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6-luna',
    extraBody: '',
    reasoningEffort: '',
    inPerM: 0,
    outPerM: 0,
    sendImages: false,
  },
  pangram: {
    enabled: false,
    apiKey: '',
    model: 'pangram-4',
    minWords: 40,
    threshold: 0.8,
    action: 'hide',
    baseUrl: 'https://text.external-api.pangram.com',
  },
  filters: FILTER_PRESETS,
  softBand: 0, // Near misses: collapse posts within this margin under a Hide filter's threshold (0 = off)
  scopes: {
    HomeTimeline: true,
    HomeLatestTimeline: true,
    TweetDetail: true,
    SearchTimeline: true,
    GenericTimelineById: true,
    ListLatestTweetsTimeline: false,
    CommunityTweetsTimeline: false,
    UserTweets: false,
    UserTweetsAndReplies: false,
    UserMedia: false,
    Likes: false,
    Bookmarks: false,
  },
  rules: {
    action: 'hide',
    protectFollowing: true,
    keywordsOnFollowed: false, // explicit opt-in if muted words should override protectFollowing
    allow: [],
    block: [],
    keywords: [],
    hidePromoted: true,
    hideModules: true, // Suggestion shelves (Who to follow, Discover more, topic carousels) — unified from xrev
    hideSocialInjected: false, // Unfollowed "Someone liked / follows / topic" injections — unified from xrev
    hideStolenVideos: true,
    hideXposed: true,
    hideReposts: false,
    hideVideos: false,
    minAccountAgeDays: 0,
    minFollowers: 0,
    blueReplyFarm: false,
    blueReplyMaxFollowers: 2000,
    hideRatio: false, // Ratioed posts (replies > factor * likes, replies >= min) — unified from xrev
    ratioFactor: 2,
    ratioMinReplies: 50,
    hideBaitPhrases: false, // Preset/editable engagement-bait phrases — unified from xrev
    baitPhrases: BAIT_PHRASE_DEFAULTS,
    allowedLangs: '', // Keep only these comma/space-separated X language codes (e.g. "en, de"); '' = all
    countries: [],
    hideAffiliates: false,
    affiliateOrgs: [],
    hideOrgAccounts: false,
    hideSensitive: false,
    hideVpnFlagged: false,
    maxUsernameChanges: 0,
    actions: { stolen: 'stamp' },
  },
  intel: { enabled: false, perMinute: 20, useXposed: true },
  context: {
    includeBio: true,
    includeAccountMeta: true,
    includeCounts: false,
    includeHandle: true,
    includeCountry: true,
    includeText: true,
    includeMedia: true,
    includeQuote: true,
    includeCard: true,
    includeType: true,
    includeChecks: true,
    images: false,
    frames: true,
    imgPerPost: 2,
    imgSide: 512,
    imgQuality: 70,
    imgSource: 'small', // '360x360' | 'small' | 'medium'
    imgFetchFormat: 'webp', // 'webp' | 'jpg' | 'png'
    imgFormat: 'jpeg', // 'jpeg' | 'webp' | 'png'
    imgVia: 'local', // 'local' | 'link'
    counts: { views: true, likes: true, reposts: true, quotes: true, replies: true, bookmarks: true },
  },
  // Preview mode: non-destructively mark Hide/Collapse posts in place without overwriting per-filter/rule actions.
  keepInFeed: false,
  keepStyle: 'stamp', // 'stamp' | 'blur_stamp' | 'blur' | 'label'
  // Upgraded Cards panel (v1.1.10): dedicated caught-posts panel docked on the right (replaces older Side Feed & Halves).
  board: {
    on: false,
    take: 'all', // 'all' | 'removed' (only Hide and Collapse)
    cols: 2,
    width: 460,
    min: false,
    pictures: true,
    show: 'all', // 'all' | 'out'
    half: true,
    beside: true,
    counts: true,
    follow: true,
    feedOrder: true,
    homeOnly: true,
    videos: true,
    autoplay: true,
  },
  holdMs: 3000,
  pendingStyle: 'glow', // 'none' | 'glow' | 'blur'
  sampling: { useTemperature: false, temperature: 0.2 },
  dailyTokenBudget: 3000000,
  concurrency: 0, // parallel judge calls; 0 = automatic per judge
  archive: { enabled: true, retentionDays: 180 },
  learning: { autoUpdate: false, maxExamples: 10, snapshot: [], updatedAt: 0 },
  ui: {
    showChip: true,
    dockMode: 'auto', // 'auto' (inside xrev bottom bar when xrev is active, floating otherwise) | 'float' (separate draggable pill)
    chip: null,
    chipMini: false,
    showPostFlag: true, // per-post ⛨ "mark as slop" button in tweet action rows
    stampAngle: -16,
    stampText: 'SLOP',
    caughtTint: 6, // red over stamped and labelled posts, in % (0 = none)
    caughtGlow: true, // soft red glow at their sides
    panelWidth: 380,
    panelHeight: 0,
    panel: null,
    feedWidth: 0,
    filterView: 'grid', // 'grid' | 'list'
    linkThresholds: false,
    linkActions: false,
    prevFilterActions: {}, // remembered individual actions before linking
  },
  debug: false,
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Give an existing setup starter filters it doesn't have yet, as they come (switched off). */
function addStarters(s, ids) {
  for (const id of ids) {
    const preset = FILTER_PRESETS.find((f) => f.id === id);
    if (!preset || s.filters.some((f) => f && f.id === id)) continue;
    const f = structuredClone(preset);
    if (s.ui?.linkThresholds && s.filters[0]) f.threshold = s.filters[0].threshold;
    if (s.ui?.linkActions && s.filters[0]) f.action = s.filters[0].action;
    s.filters = [...s.filters, f];
  }
}

/** Merge stored settings over defaults (one level deep for nested groups). */
export function withDefaults(stored) {
  const s = structuredClone(DEFAULTS);
  // A new install: nothing runs before the person agrees, and no AI is chosen for them.
  if (!isObj(stored)) return { ...s, agreed: false, backend: 'none' };
  for (const [k, v] of Object.entries(stored)) {
    if (v === undefined) continue;
    if (isObj(v) && isObj(s[k])) s[k] = { ...s[k], ...v };
    else s[k] = v;
  }
  if (isObj(stored.context?.counts)) s.context.counts = { ...DEFAULTS.context.counts, ...stored.context.counts };
  if (isObj(stored.rules?.actions)) s.rules.actions = { ...DEFAULTS.rules.actions, ...stored.rules.actions };
  if (!Array.isArray(s.rules.baitPhrases)) s.rules.baitPhrases = structuredClone(BAIT_PHRASE_DEFAULTS);
  if (!Array.isArray(s.filters)) s.filters = structuredClone(FILTER_PRESETS);

  if ((Number(stored.schema) || 1) < 2) {
    s.pendingStyle = 'glow';
    s.schema = 2;
  }
  if ((Number(stored.schema) || 1) < 3) {
    for (const id of ['f_brand']) {
      const preset = FILTER_PRESETS.find((f) => f.id === id);
      if (preset && !s.filters.some((f) => f && f.id === id)) s.filters.push(structuredClone(preset));
    }
    if (stored.pendingStyle === undefined) s.pendingStyle = (Number(stored.schema) || 1) >= 2 && stored.maskPending ? 'blur' : 'glow';
    s.schema = 3;
  }
  if ((Number(stored.schema) || 1) < 4) {
    const was = stored[stored.backend || s.backend];
    if (!(stored.context && 'images' in stored.context) && was && was.sendImages) s.context.images = true;
    s.schema = 4;
  }
  if ((Number(stored.schema) || 1) < 5) {
    addStarters(s, ['f_race', 'f_porn', 'f_celeb']);
    s.schema = 5;
  }
  if ((Number(stored.schema) || 1) < 6) {
    const ob = stored.bridge || {};
    if (!('onLimit' in ob)) s.bridge.onLimit = ob.failover === false ? 'off' : ob.failoverStyle === 'mine' ? 'mine' : 'ask';
    s.schema = 6;
  }
  if ((Number(stored.schema) || 1) < 7) {
    addStarters(s, ['f_crypto', 'f_memes', 'f_bait', 'f_aidrama']);
    s.schema = 7;
  }
  if ((Number(stored.schema) || 1) < 8) {
    const ob = isObj(stored.bridge) ? stored.bridge : {};
    if (!isObj(stored.backup)) {
      const how = s.bridge.onLimit || (ob.failover === false ? 'off' : 'ask');
      s.backup.on = how === 'fast' || how === 'mine';
      if (ob.fastCodexModel) Object.assign(s.backup, { judge: 'codex', model: String(ob.fastCodexModel) });
    }
    for (const k of ['failover', 'failoverStyle', 'fastCodexModel', 'onLimit', 'limitAnswer']) delete s.bridge[k];
    if (!ob.agyModel || ob.agyModel === 'gemini-4-hydrogen') s.bridge.agyModel = 'gemini-helium-low';
    s.schema = 8;
  }
  if ((Number(stored.schema) || 1) < 9) {
    if (stored.maskPending && Number(stored.schema) >= 2 && stored.pendingStyle === undefined) s.pendingStyle = 'blur';
    if (Number(stored.bridge?.batchSize) === 16) s.bridge.batchSize = 0;
    if (Number(stored.concurrency) === 6) s.concurrency = 0;
    s.schema = 9;
  }
  // v1.22 (schema 10): consolidate obsolete Side Feed / Two halves onto the upgraded Cards panel, keep Preview mode non-destructive,
  // drop slow DOM picture-reading hack (thumbs.js direct WebP fetch is the upgraded path), and default dockMode to 'auto'.
  if ((Number(stored.schema) || 1) < 10) {
    if (stored.halves && !s.keepInFeed) s.board.on = true;
    for (const k of ['halves', 'maskPending']) delete s[k];
    for (const k of ['where', 'live', 'cards']) delete s.board[k];
    for (const k of ['imgFromPage', 'imgPageWaitSec', 'imgPageFallback']) delete s.context[k];
    if (!s.ui.dockMode) s.ui.dockMode = 'auto';
    s.schema = 10;
  }
  // Clean up legacy fields even if present in imported JSON
  for (const k of ['halves', 'maskPending']) delete s[k];
  for (const k of ['where', 'live', 'cards']) delete s.board[k];
  for (const k of ['imgFromPage', 'imgPageWaitSec', 'imgPageFallback']) delete s.context[k];
  if (!['none', 'glow', 'blur'].includes(s.pendingStyle)) s.pendingStyle = 'glow';
  if (!['auto', 'float'].includes(s.ui.dockMode)) s.ui.dockMode = 'auto';
  if (!['grid', 'list'].includes(s.ui.filterView)) s.ui.filterView = 'grid';
  if (!['stamp', 'blur_stamp', 'blur', 'label'].includes(s.keepStyle)) s.keepStyle = 'stamp';
  return s;
}

let cache = null;

export async function getSettings() {
  if (!cache) {
    const r = await chrome.storage.local.get(SETTINGS_KEY);
    cache = withDefaults(r[SETTINGS_KEY]);
  }
  return cache;
}

export function invalidateSettings() {
  cache = null;
}

export async function saveSettings(next) {
  const merged = withDefaults(next);
  await chrome.storage.local.set({ [SETTINGS_KEY]: merged });
  cache = merged;
  return merged;
}

export async function patchSettings(patch) {
  const cur = await getSettings();
  return saveSettings({ ...cur, ...patch });
}

// ---------- the four switches: All, Judge, xrev, Post logger ----------

export const allOn = (s) => s?.allOn !== false && s?.agreed !== false;
/** Is the judge (AI filters and free rules) working now? */
export const filterOn = (s) => allOn(s) && !!s?.enabled;
/** Should this add-on ('xrev' | 'grabber') run? */
export const moduleOn = (s, key) => allOn(s) && s?.modules?.[key] !== false;

/** Flip one of the four switches: 'all' | 'judge' | 'xrev' | 'grabber'. Returns what to save. */
export function switchPatch(s, key, on) {
  if (key === 'all') return { allOn: !!on };
  const wake = on && !allOn(s);
  const modules = wake ? { ...s.modules, xrev: false, grabber: false } : { ...s.modules };
  if (key === 'judge') return { enabled: !!on, ...(wake ? { allOn: true, modules } : {}) };
  if (key === 'xrev' || key === 'grabber') return { modules: { ...modules, [key]: !!on }, ...(wake ? { allOn: true, enabled: false } : {}) };
  return {};
}

// ---------- caught-post display modes: In place, Cards panel, Preview mode ----------

/** Is the upgraded Cards panel active? (Preview mode takes precedence if keepInFeed is true.) */
export const cardsPanelOn = (s) => !!s?.board?.on && !s?.keepInFeed;
export const sideColumn = cardsPanelOn;

/** Which non-hidden caught actions move out of the feed into the Cards panel. */
export function goesAside(action, s) {
  if (!action || action === 'show' || action === 'hide') return false;
  return action === 'collapse' || s?.board?.take !== 'removed';
}

export const homeFeed = (op, path) =>
  /^Home(Latest)?Timeline$/.test(op || '') || (/^\/home\/?$/.test(path || '') && /^(List|Communit|Generic)/.test(op || ''));

/** Map a raw verdict according to Preview mode or Cards panel. */
export function presentVerdict(v, s) {
  if (!v || (!s?.keepInFeed && !cardsPanelOn(s))) return v;
  if (v.src === 'you') return v;
  if (cardsPanelOn(s)) return goesAside(v.action, s) ? { ...v, action: 'hide', side: v.action } : v;
  if (v.action !== 'hide' && v.action !== 'collapse') return v;
  const style = ['stamp', 'blur_stamp', 'blur', 'label'].includes(s.keepStyle) ? s.keepStyle : 'stamp';
  return { ...v, action: style, kept: v.action };
}

export function presentVerdicts(map, s, op, path) {
  if ((!s?.keepInFeed && !cardsPanelOn(s)) || !map) return map;
  if (cardsPanelOn(s) && s.board.homeOnly !== false && op && !homeFeed(op, path)) return map;
  const out = {};
  for (const [id, v] of Object.entries(map)) out[id] = presentVerdict(v, s);
  return out;
}

/** Does any active AI filter (or Cards panel) remove posts from X's network response? */
export function aiRemovesPosts(s) {
  if (!s || s.backend === 'none' || s.keepInFeed) return false;
  const enabledFilters = (s.filters || []).filter((f) => f && f.enabled);
  const pangramOn = !!(s.pangram?.enabled && s.pangram?.apiKey);
  if (cardsPanelOn(s)) {
    const wants = (act) => act === 'hide' || goesAside(act || 'hide', s);
    return enabledFilters.some((f) => wants(f.action || 'hide')) || (pangramOn && wants(s.pangram.action || 'hide'));
  }
  return enabledFilters.some((f) => (f.action || 'hide') === 'hide') || (pangramOn && (s.pangram.action || 'hide') === 'hide');
}

// ---------- main judge and backup ----------

export const SUBSCRIPTIONS = ['claude', 'codex', 'agy', 'gemini'];
export const JUDGE_NAMES = {
  claude: 'Claude',
  codex: 'ChatGPT',
  agy: 'Antigravity',
  gemini: 'Gemini',
  jev: 'Jev',
  cfjev: 'Jev (Cloudflare)',
  anthropic: 'Claude API',
  openai: 'API model',
};
const SUB_MODEL = { claude: 'claudeModel', codex: 'codexModel', agy: 'agyModel', gemini: 'geminiModel' };
export const AUTO_BACKUPS = [
  { judge: 'claude', model: 'haiku', effort: 'low' },
  { judge: 'agy', model: 'gemini-helium-low' },
  { judge: 'codex', model: 'gpt-6-luna', effort: 'low' },
];

export const mainJudge = (s) => (s.backend === 'bridge' ? s.bridge?.provider || 'auto' : s.backend);

export function withJudge(s, { judge, model, effort, baseUrl, apiKey } = {}) {
  if (SUBSCRIPTIONS.includes(judge)) {
    const bridge = { ...s.bridge, provider: judge };
    if (model) bridge[SUB_MODEL[judge]] = model;
    if (judge === 'claude') bridge.claudeEffort = effort || 'low';
    if (judge === 'codex') Object.assign(bridge, { codexEffort: effort || 'low', codexFast: false });
    return { ...s, backend: 'bridge', bridge };
  }
  if (!['jev', 'cfjev', 'anthropic', 'openai'].includes(judge)) return s;
  const c = { ...s[judge] };
  if (model) c.model = model;
  if (judge === 'anthropic') c.effort = effort || 'low';
  if (judge === 'openai') {
    if (baseUrl && baseUrl !== c.baseUrl) Object.assign(c, { baseUrl, apiKey: apiKey || '', extraBody: '', reasoningEffort: '', inPerM: 0, outPerM: 0 });
    if (effort && !/non-reasoning/.test(c.model) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(c.baseUrl)) c.reasoningEffort = effort;
  }
  return { ...s, backend: judge, [judge]: c };
}

export function backupRuns(s) {
  const b = s.backup || {};
  return !!b.on || !!(b.answer?.run && Number(b.answer.until) > Date.now());
}
export const staysPaused = (s) => !s.backup?.on && s.backup?.answer?.run === false && Number(s.backup.answer.until) > Date.now();

export function backupChoices(s, busy = '') {
  const b = s.backup || {};
  if (b.judge && b.judge !== 'auto') return [withJudge(s, b)];
  const never = new Set(Array.isArray(s.bridge?.neverUse) ? s.bridge.neverUse : []);
  const skip = busy || mainJudge(s);
  return AUTO_BACKUPS.filter((x) => x.judge !== skip && !never.has(x.judge)).map((x) => withJudge(s, x));
}

/** What the page-world interceptor and the content script need. */
export function pageConfig(s) {
  return {
    enabled: filterOn(s),
    allOn: allOn(s),
    judge: !!s.enabled,
    holdMs: Math.max(0, Math.min(10000, Number(s.holdMs) || 0)),
    pendingStyle: s.pendingStyle,
    aiRemoves: aiRemovesPosts(s),
    hideModules: filterOn(s) && s.rules?.hideModules !== false,
    debug: !!s.debug,
    ops: Object.keys(s.scopes || {}).filter((k) => s.scopes[k]),
    showChip: s.ui?.showChip !== false,
    dockMode: s.ui?.dockMode === 'float' ? 'float' : 'auto',
    chip: s.ui?.chip || null,
    chipMini: !!s.ui?.chipMini,
    showPostFlag: s.ui?.showPostFlag !== false,
    stampAngle: Number.isFinite(+s.ui?.stampAngle) ? Math.max(-45, Math.min(45, +s.ui.stampAngle)) : -16,
    stampText: String(s.ui?.stampText || 'SLOP').trim().slice(0, 20) || 'SLOP',
    caughtTint: Number.isFinite(+s.ui?.caughtTint) ? Math.max(0, Math.min(40, +s.ui.caughtTint)) : 6,
    caughtGlow: s.ui?.caughtGlow !== false,
    panelWidth: Number.isFinite(+s.ui?.panelWidth) ? Math.max(280, Math.min(1400, Math.round(+s.ui.panelWidth))) : 380,
    panelHeight: Number.isFinite(+s.ui?.panelHeight) && +s.ui.panelHeight > 0 ? Math.max(200, Math.min(2000, Math.round(+s.ui.panelHeight))) : 0,
    panel: s.ui?.panel && Number.isFinite(+s.ui.panel.x) && Number.isFinite(+s.ui.panel.y) ? { x: +s.ui.panel.x, y: +s.ui.panel.y } : null,
    linkActions: !!s.ui?.linkActions,
    keepInFeed: !!s.keepInFeed,
    keepStyle: ['stamp', 'blur_stamp', 'blur', 'label'].includes(s.keepStyle) ? s.keepStyle : 'stamp',
    board: {
      on: !!s.board?.on,
      take: s.board?.take === 'removed' ? 'removed' : 'all',
      cols: [1, 2, 3, 4].includes(Number(s.board?.cols)) ? Number(s.board.cols) : 2,
      width: Math.min(1400, Math.max(260, Number(s.board?.width) || 460)),
      min: !!s.board?.min,
      pictures: s.board?.pictures !== false,
      show: s.board?.show === 'out' ? 'out' : 'all',
      half: !!s.board?.half,
      beside: s.board?.beside !== false,
      counts: s.board?.counts !== false,
      follow: s.board?.follow !== false,
      feedOrder: s.board?.feedOrder !== false,
      homeOnly: s.board?.homeOnly !== false,
      videos: s.board?.videos !== false,
      autoplay: s.board?.autoplay !== false,
    },
    modules: {
      xrev: moduleOn(s, 'xrev'),
      grabber: moduleOn(s, 'grabber'),
      want: { xrev: s.modules?.xrev !== false, grabber: s.modules?.grabber !== false },
      cfFirst: s.modules?.cfFirst !== false,
      logFiltered: s.modules?.logFiltered !== false,
    },
    limitNotice: s.bridge?.limitNotice !== false,
    xposed: allOn(s) && s.intel?.useXposed !== false,
    lookups: allOn(s) && !!s.intel?.enabled,
    filters: (Array.isArray(s.filters) ? s.filters : [])
      .filter((f) => f && f.id)
      .map((f) => ({ id: String(f.id), name: String(f.name || '').slice(0, 60), enabled: !!f.enabled, action: String(f.action || 'hide') })),
    feedWidth: allOn(s) && Number.isFinite(+s.ui?.feedWidth) && +s.ui.feedWidth > 0 ? Math.max(420, Math.min(1900, Math.round(+s.ui.feedWidth))) : 0,
  };
}

/** Identifier for "which model produced a score", so scores from different models never mix. */
export function judgeId(s) {
  switch (s.backend) {
    case 'bridge': {
      const b = s.bridge || {};
      const p = b.provider || 'auto';
      const ce = b.claudeEffort ? `:${b.claudeEffort}` : '';
      const sub =
        p === 'claude' ? (b.claudeModel || 'haiku') + ce :
        p === 'codex' ? `${b.codexModel || 'default'}:${b.codexEffort || 'low'}` :
        p === 'gemini' ? b.geminiModel || 'flash' :
        p === 'agy' ? b.agyModel || 'gemini-helium-low' : 'auto' + (ce ? `:claude${ce}` : '');
      return `bridge:${p}:${sub}`;
    }
    case 'jev':
      return 'jev:' + (s.jev.model || 'jev-latest');
    case 'cfjev':
      return 'cfjev:' + (s.cfjev.model || 'typesafe/jev');
    case 'anthropic': {
      const e = s.anthropic.effort || 'low';
      return 'anthropic:' + s.anthropic.model + (e !== 'low' ? `:${e}` : '');
    }
    case 'openai':
      return 'openai:' + s.openai.baseUrl + ':' + s.openai.model + (s.openai.reasoningEffort ? `:re=${s.openai.reasoningEffort}` : '');
    default:
      return 'none';
  }
}

/** Enabled filters with a cache key that changes whenever the question, model, temperature or context settings change. */
export function activeFilters(s) {
  if (s.backend === 'none') return [];
  const snap = Array.isArray(s.learning?.snapshot) ? s.learning.snapshot : [];
  const learnSig = snap.length ? ':L' + hash(snap.map((x) => `${x.slop ? 1 : 0}:${x.id || x.text}`).join('|')) : '';
  const tempSig = s.sampling?.useTemperature ? `:T${Number(s.sampling.temperature) || 0}` : '';
  const ctx = contextSig(s.context) + (judgeSendsImages(s) ? ':img' : '') + learnSig + tempSig;
  return (s.filters || [])
    .filter((f) => f && f.enabled && String(f.question || '').trim())
    .map((f) => ({
      id: safeId(f.id),
      name: String(f.name || f.id),
      question: String(f.question).trim(),
      threshold: Number.isFinite(+f.threshold) ? +f.threshold : 0.6,
      action: ['hide', 'blur', 'stamp', 'blur_stamp', 'collapse', 'label'].includes(f.action) ? f.action : 'hide',
      qhash: hash(judgeId(s) + '\n' + ctx + '\n' + String(f.question).trim()),
    }));
}

export function contextSig(c = {}) {
  let sig = JSON.stringify({ includeBio: c.includeBio, includeAccountMeta: c.includeAccountMeta, includeCounts: c.includeCounts });
  for (const k of ['includeHandle', 'includeCountry', 'includeText', 'includeMedia', 'includeQuote', 'includeCard', 'includeType', 'includeChecks']) {
    if (c[k] === false) sig += ':no' + k.slice(7);
  }
  if (c.includeCounts) {
    const k = c.counts || {};
    const all = ['views', 'likes', 'reposts', 'quotes', 'replies', 'bookmarks'];
    const on = all.filter((x) => k[x] !== false);
    if (on.length < all.length) sig += ':counts=' + on.join(',');
  }
  return sig;
}

export const textOnly = (s) => s.backend === 'bridge' && ['agy', 'gemini'].includes(s.bridge?.provider);

export function judgeSendsImages(s) {
  if (!s.context?.images) return false;
  if (textOnly(s)) return false;
  return ['jev', 'anthropic', 'openai', 'bridge'].includes(s.backend);
}

export const EFFORTS = {
  claude: [
    { id: '', label: 'Default', hint: "Claude Code's own setting (your claude.ai plan default)." },
    { id: 'low', label: 'Low', hint: 'Fastest. Plenty for spotting feed slop; recommended.' },
    { id: 'medium', label: 'Medium', hint: 'A little more thought for borderline posts; slower.' },
    { id: 'high', label: 'High', hint: 'Deeper reasoning; noticeably slower and uses more of your plan limits.' },
    { id: 'xhigh', label: 'XHigh', hint: 'Extra deep reasoning; slow. Rarely worth it for a feed filter.' },
    { id: 'max', label: 'Max', hint: 'Maximum reasoning; slowest and heaviest on your limits.' },
  ],
  codexFallback: [
    { id: 'low', label: 'Low', hint: 'Fast responses with lighter reasoning (recommended).' },
    { id: 'medium', label: 'Medium', hint: 'Balances speed and reasoning depth.' },
    { id: 'high', label: 'High', hint: 'Greater reasoning depth; slower.' },
    { id: 'xhigh', label: 'XHigh', hint: 'Extra high reasoning depth; slow.' },
    { id: 'max', label: 'Max', hint: 'Maximum reasoning depth; slowest.' },
    { id: 'minimal', label: 'Minimal', hint: 'Older GPT-5 models only; newer ones reject it.' },
    { id: 'none', label: 'None', hint: 'Older GPT-5 models only; newer ones reject it.' },
  ],
  anthropic: [
    { id: 'low', label: 'Low', hint: 'Fastest and cheapest (recommended).' },
    { id: 'medium', label: 'Medium', hint: 'More careful on borderline posts; costs more output tokens.' },
    { id: 'high', label: 'High', hint: 'Deeper reasoning; slower and pricier.' },
    { id: 'xhigh', label: 'XHigh', hint: 'Extra deep reasoning; slow and pricey.' },
    { id: 'max', label: 'Max', hint: 'Maximum reasoning; slowest and most expensive.' },
  ],
  openai: [
    { id: '', label: 'Not sent', hint: "Don't send reasoning_effort (needed for most non-reasoning and local models)." },
    { id: 'none', label: 'None', hint: 'No reasoning (GPT-5-style models that support it).' },
    { id: 'minimal', label: 'Minimal', hint: 'Barely any reasoning; fastest.' },
    { id: 'low', label: 'Low', hint: 'Light reasoning; fast.' },
    { id: 'medium', label: 'Medium', hint: 'Balanced.' },
    { id: 'high', label: 'High', hint: 'Deeper reasoning; slower.' },
    { id: 'xhigh', label: 'XHigh', hint: 'Extra deep reasoning (newest models only).' },
  ],
};

export const safeId = (id) => String(id || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40) || 'f_unnamed';

export function newFilterId() {
  return 'f_' + Math.random().toString(36).slice(2, 8);
}

/** Remember individual filter actions when linking, and restore them when switching back to "Different per filter". */
export function applyLinkedActions(s, modeOrAction) {
  const filters = Array.isArray(s.filters) ? s.filters : [];
  if (modeOrAction === 'each') {
    const prev = isObj(s.ui?.prevFilterActions) ? s.ui.prevFilterActions : {};
    const nextFilters = filters.map((f) => {
      if (!f || !f.id) return f;
      const saved = prev[f.id];
      return ['hide', 'collapse', 'stamp', 'blur_stamp', 'blur', 'label'].includes(saved) ? { ...f, action: saved } : f;
    });
    return { filters: nextFilters, ui: { ...(s.ui || {}), linkActions: false } };
  }
  const prev = !s.ui?.linkActions
    ? Object.fromEntries(filters.filter((f) => f && f.id).map((f) => [f.id, f.action || 'hide']))
    : isObj(s.ui?.prevFilterActions)
      ? s.ui.prevFilterActions
      : {};
  const nextFilters = filters.map((f) => (f && f.id ? { ...f, action: modeOrAction } : f));
  return { filters: nextFilters, ui: { ...(s.ui || {}), linkActions: true, prevFilterActions: prev } };
}
