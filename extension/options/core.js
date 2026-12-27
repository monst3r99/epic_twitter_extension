// The settings page: the settings themselves (S), saving, small helpers, and tying inputs to settings by data-path.

import { saveSettings } from '../shared/settings.js';
import { parseList } from '../shared/util.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export let S = null;
export const setS = (next) => (S = next);
export let saving = false;

export const PROVIDERS = {
  claude: { name: 'Claude', long: 'Claude (Pro / Max)' },
  codex: { name: 'ChatGPT', long: 'ChatGPT (Plus / Pro)' },
  agy: { name: 'Antigravity', long: 'Google Antigravity (agy)' },
  gemini: { name: 'Gemini', long: 'Google Gemini (CLI)' },
};
export const AUTO_ORDER = ['claude', 'codex', 'agy', 'gemini'];

/** What the rest of the page does when settings change (set in options.js: this file knows nothing of the others). */
export const hooks = { saved() {}, fieldsBound() {}, fieldChanged() {} };

// ------------------------------------------------------------ helpers

export const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k] ?? (o[k] = {});
  o[keys[keys.length - 1]] = value;
}
export function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
export function btn(text, cls, onClick, title) {
  const b = el('button', cls || '', text);
  b.type = 'button';
  if (title) b.title = title;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}
export const pct = (x) => `${Math.round(x * 100)}%`;
export const money = (x) => (x >= 1 ? `$${x.toFixed(2)}` : x >= 0.01 ? `$${x.toFixed(3)}` : x > 0 ? `$${x.toFixed(4)}` : '$0');
const fmtOut = (path, v) =>
  path === 'holdMs'
    ? +v === 0
      ? 'never'
      : `${(+v / 1000).toFixed(1)} s`
    : path === 'softBand'
      ? +v === 0
        ? 'off'
        : `${Math.round(+v * 100)}%`
    : path === 'ui.caughtTint'
      ? +v === 0
        ? 'off'
        : `${Number(v)}%`
    : path === 'ui.stampAngle'
      ? `${Number(v)}°`
      : path === 'ui.panelWidth' || path === 'context.imgSide'
        ? `${Number(v)} px`
      : path === 'context.imgQuality'
        ? `${Number(v)}%`
      : path === 'context.imgPerPost'
        ? `${Number(v)}`
        : path === 'ui.panelHeight' || path === 'ui.feedWidth'
          ? +v === 0
            ? 'auto'
            : `${Number(v)} px`
          : Number(v).toFixed(2);
export const send = (msg) => chrome.runtime.sendMessage(msg);
export const effortLabel = (id) => (id === '' ? 'Default' : id === 'xhigh' ? 'XHigh' : id.charAt(0).toUpperCase() + id.slice(1));

let toastTimer = 0;
export function toast(text, ms = 2600) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

/** Run an async action with the button showing it's busy. */
export async function busy(button, fn) {
  if (!button) return fn();
  button.disabled = true;
  button.classList.add('busy');
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.classList.remove('busy');
  }
}

export function showMsg(text, kind = '') {
  const m = $('#bridgeMsg');
  if (!m) return;
  m.hidden = !text;
  m.className = `msg ${kind}`;
  m.textContent = text || '';
}

let saveTimer = 0;
export function scheduleSave() {
  clearTimeout(saveTimer);
  const sv = $('#saved');
  sv.textContent = 'Saving…';
  sv.classList.remove('ok');
  saveTimer = setTimeout(saveNow, 350);
}
export async function saveNow() {
  clearTimeout(saveTimer);
  const sv = $('#saved');
  saving = true;
  try {
    S = await saveSettings(S);
    sv.textContent = '✓ Saved';
    sv.classList.add('ok');
    hooks.saved();
  } catch (e) {
    sv.textContent = `Could not save: ${e.message}`;
  } finally {
    setTimeout(() => (saving = false), 50);
  }
}

// ------------------------------------------------------------ binding simple fields

export function syncInput(input) {
  const path = input.dataset.path;
  const v = getPath(S, path);
  if (input.type === 'checkbox') input.checked = !!v;
  else if (input.type === 'radio') input.checked = String(v ?? '') === input.value;
  else if (document.activeElement !== input) input.value = v ?? '';
  const out = $(`[data-out="${path}"]`);
  if (out && input.type !== 'radio') out.textContent = fmtOut(path, input.value);
}

export function bindInput(input) {
  if (input.dataset.bound) return;
  input.dataset.bound = '1';
  const evt = input.type === 'checkbox' || input.type === 'radio' || input.tagName === 'SELECT' ? 'change' : 'input';
  input.addEventListener(evt, () => {
    const path = input.dataset.path;
    let val;
    if (input.type === 'radio') {
      if (!input.checked) return;
      val = input.value;
    } else if (input.type === 'checkbox') val = input.checked;
    else if (input.type === 'number' || input.type === 'range' || input.dataset.num) val = input.value === '' ? 0 : Number(input.value);
    else val = input.value.trim();
    setPath(S, path, val);
    const o = $(`[data-out="${path}"]`);
    if (o) o.textContent = fmtOut(path, input.value);
    hooks.fieldChanged(path, input);
    scheduleSave();
  });
}

export function bindFields() {
  for (const input of $$('[data-path]')) {
    syncInput(input);
    bindInput(input);
  }
  for (const ta of $$('[data-list]')) {
    const path = ta.dataset.list;
    if (document.activeElement !== ta) ta.value = (getPath(S, path) || []).join('\n');
    if (ta.dataset.bound) continue;
    ta.dataset.bound = '1';
    ta.addEventListener('input', () => {
      setPath(S, path, parseList(ta.value));
      scheduleSave();
    });
  }
  hooks.fieldsBound();
}
