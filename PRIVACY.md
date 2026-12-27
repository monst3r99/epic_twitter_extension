# Privacy policy: Feed Firewall

Last updated: 27 December 2026

Feed Firewall is a browser extension that filters and arranges your X (Twitter) feed. **The developer runs no server, collects
nothing and never receives your data.** There are no ads, no analytics and no tracking. Nothing below happens until you agree
on the extension's first screen.

## What it handles

- **Posts X loads for you:** text, pictures and video previews, links, counts such as likes and views, and the authors' names,
  handles, bios and public profile details.
- **X's own requests:** the extension reads X's timeline answers in the page. It reuses the headers X sends, including your
  session's authorization, only for requests to X that you start or switch on. These are never stored or sent anywhere else.
- **What you enter:** settings, filters, lists of accounts and words, and any API keys.

## What is stored, and where

Everything is stored in your own browser:

- settings, filters, lists and API keys (API keys are stored unencrypted, as browser extension storage is)
- the archive of judged posts with scores and your corrections, kept for 180 days unless you change it or switch it off.
  Posts you marked *Slop* or *Not slop* stay until you clear the archive
- cached scores, country details of accounts if known, and daily counts
- the add-ons' settings, in X's site storage

Removing the extension deletes its storage. The add-ons' settings stay in X's site data until you clear that. Backup and export
files are saved only when you ask, and backups can contain your API keys.

## Who receives data

Only the services you choose:

| When | Who receives it | What |
|---|---|---|
| You pick an AI judge | that service: Anthropic (Claude), OpenAI (ChatGPT), Google, TypeSafe, Cloudflare, xAI, OpenRouter, Groq, or an address you enter | the posts to be judged, with the details switched on under *What the judge sees*, your filter questions, your API key for that service, and up to 10 posts you marked yourself if you use calibration |
| You use the Subscription Bridge | a program on your own PC, which passes posts to the Claude, ChatGPT or Google plan you are signed in to | the same |
| You switch on a backup model | that service | the same |
| You switch on Pangram | Pangram | the text of longer posts and your Pangram key |
| You use X | X | normal use, small copies of pictures to judge, and actions you start such as like, repost, block or mute. Account country lookups only if you switch them on |

Those services handle what they receive under their own privacy policies. With *Rules only*, no post is sent to an AI.

Data is never sold, used for ads, used for credit decisions, or read by the developer. It is used only to filter and arrange
your feed. The use of information received by this extension adheres to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the Limited Use requirements.

## Your choices

Switch everything off with one switch, choose *Rules only*, choose what the judge sees, switch the archive off or empty it, or
remove the extension.

## Questions

Open an issue at https://github.com/monst3r99/epic_twitter_extension/issues. Changes to this policy are published on this page.
