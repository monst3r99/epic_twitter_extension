// The "Don't show me…" box: plain words in, a setting out. What X marks itself (videos, reposts, ads, shelves …),
// an @account and a "quoted word" become free rules, which are exact and cost nothing. Anything else becomes a filter for the judge.

const FREE = [
  [/^(ads?|adverts?|advertisements?|promoted( posts?)?|sponsored( posts?)?)$/, 'hidePromoted', 'Promoted posts (ads)'],
  [/^(reposts?|retweets?|rts?)$/, 'hideReposts', 'Reposts'],
  [/^(videos?|gifs?|videos? (and|or|&) gifs?|video posts?|posts? with (a )?videos?)$/, 'hideVideos', 'All posts with video or GIFs'],
  [/^(nsfw|nudity|porn|gore|sensitive( media| content)?|adult content)$/, 'hideSensitive', 'Media X marks as sensitive'],
  [/^(brands?|companies|organi[sz]ations?|company accounts|brand accounts|gold checks?)$/, 'hideOrgAccounts', 'Organization accounts'],
  [/^((stolen|re-?uploaded) videos?)$/, 'hideStolenVideos', 'Re-uploaded viral videos'],
  [/^(who to follow|discover more|suggestions?|suggestion shelves|suggested accounts|topic carousels?)$/, 'hideModules', 'Suggestion shelves (Who to follow / Discover more)'],
  [/^(ratio(ed)?( posts?)?|high reply ratio)$/, 'hideRatio', 'Ratioed posts (more replies than likes)'],
  [/^(social injections?|liked by|followed by|someone liked)$/, 'hideSocialInjected', 'Unfollowed social/topic injections'],
];

/** @returns {{kind:'rule',key:string,label:string}|{kind:'block',handle:string}|{kind:'word',word:string}|{kind:'filter',name:string,question:string}|null} */
export function quickAdd(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  if (!text) return null;
  const at = /^@([A-Za-z0-9_]{1,15})$/.exec(text);
  if (at) return { kind: 'block', handle: at[1] };
  const quoted = /^["“”'‘’](.{1,80})["“”'‘’]$/.exec(text);
  if (quoted) return { kind: 'word', word: quoted[1].trim() };
  const low = text.toLowerCase().replace(/^(any |all |the )/, '');
  for (const [re, key, label] of FREE) if (re.test(low)) return { kind: 'rule', key, label };
  const name = (text[0].toUpperCase() + text.slice(1)).slice(0, 40).replace(/\?$/, '');
  if (/\?$/.test(text)) return { kind: 'filter', name, question: text };
  return { kind: 'filter', name, question: `Would someone who does not want to see "${text}" in their feed want this post hidden?` };
}
