# Feed Firewall

A Chrome / Brave / Edge extension that has an AI model read the posts in your X feed and hides, labels, stamps, blurs or
collapses the ones you don't want. Hidden posts are taken out **before X draws them**.

By [firmclaw189](https://x.com/firmclaw189) · [MIT licence](LICENSE) · AI agents: read [README_FOR_BOTS.md](README_FOR_BOTS.md)

![An X feed in four columns, with caught posts in red and labelled with the reason](feed.png)

- **Say what you don't want in plain words**: "crypto shilling", "rage bait". Every match shows its reason and score.
- **Free rules** that need no AI: ads, reposts, videos, muted words, accounts, countries, languages, re-uploaded videos and more.
- **Your choice of judge**: a Claude, ChatGPT or Google plan you already have, an API key, a local model, or rules only.
- **Two add-ons included**, each with its own switch: **xrev** (columns, split panel, mini player, hotkeys, quick block)
  and **Post logger** (keeps the posts X loads, to copy or save).

## Install

1. Download this repository (**Code › Download ZIP**) and unpack it somewhere it can stay.
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), switch on **Developer mode**, click
   **Load unpacked** and pick the `extension` folder.
3. The settings open by themselves. Read the first screen and agree, or nothing is switched on. Then pick a judge under **AI Judge**:

| Judge | What you need |
|---|---|
| Subscription Bridge | Windows, and a Claude, ChatGPT or Google plan. Double-click `enable-autostart.cmd` once, then log in from the settings |
| Claude API, OpenAI-compatible, Jev | your own API key. "OpenAI-compatible" also covers Grok, Gemini, OpenRouter, Groq, and local Ollama / LM Studio |
| Rules only | nothing |

4. Reload X.

If Windows warns about a `.cmd` file from the internet, that's because it isn't signed. You can open it in Notepad first to
see what it runs.

If you move the folder, load it again and run `enable-autostart.cmd` again. If you already use xrev or Tweet Grabber as
userscripts, switch those off.

## Using it

- **⛨ on X** shows what was caught and why. **Not slop** brings a post back, **Never filter this account** spares its author.
  The *Filters* tab switches filters and sets what happens to caught posts.
- **⛨ under a post** catches one the judge missed.
- **Don't show me…** (Settings › Filters) adds a filter in your own words. `ads`, `videos`, `reposts`, an `@account` or a
  `"quoted word"` become free rules.
- Only **Hide** makes the feed wait for the judge. With every other action posts show at once and get marked when it answers.

## What happens to a caught post

| Action | What you see |
|---|---|
| Hide | nothing: the post is removed |
| Collapse | one line with the reason and a *Show* button |
| Label | the reason in red above the post, with a red tint and a soft glow at the sides |
| SLOP stamp | a stamp across the post with the reason |
| Blur, Blur + stamp | a blurred post you can reveal |

One menu sets it for all filters, or each filter has its own. The strength of the red tint and the glow are in the ⛨ window
and under Settings › On X. *Where caught posts go* can also move them to a **Cards panel** at the side, or switch on
**Preview mode**, which marks posts that would have been removed.

## The bridge

A small PowerShell program on your own PC (`localhost:4310`) that runs the official Claude, Codex or Antigravity program for
each batch of posts, so the judge uses your plan. The extension starts it when it's needed.

| File | What it does |
|---|---|
| `enable-autostart.cmd` / `disable-autostart.cmd` | lets the extension start the bridge, or stops that. No admin rights needed |
| `start-bridge.cmd` / `stop-bridge.cmd` | starts it in a window (to see errors), or stops it |

## Privacy

- The full policy is in [PRIVACY.md](PRIVACY.md).
- There is no server of ours and no tracking. Settings, API keys and the archive of judged posts stay in your browser.
- The judge you pick gets the posts, and only the parts switched on under *What the judge sees*.
- Full backups can contain your API keys. Don't share them.

Not affiliated with X, Anthropic, OpenAI or Google. X changes often: if filtering stops working, that's the likely reason.

## If something doesn't work

- **Nothing gets caught:** open the ⛨ window. Its status line says what's wrong, for example that the bridge isn't running
  or a plan is at its limit.
- **The bridge doesn't start:** run `start-bridge.cmd` and read the message in its window.
- **The feed loads slowly:** only filters set to *Hide* make it wait. Pick another action, or lower the wait under
  Settings › On X.
- **The red glow flickers:** switch off *Red glow* in the ⛨ window.
- **Two sets of columns or buttons:** xrev or Tweet Grabber is also running as a userscript. Switch that one off.

## Good to know

- Judging costs usage on your plan, or money on an API key. Settings › Overview shows today's tokens.
- The bridge is for Windows only. On Mac and Linux, use an API key, a local model or rules only.
- An AI judge makes mistakes. *Not slop* and ⛨ under a post record them, and Settings › Archive & Tuning uses them to tune it.

## Credits

Ideas came from [X-Posed](https://github.com/xaitax) and Bouncer (no code was taken from either). If X-Posed runs too, Feed
Firewall reads the countries it shows and respects the accounts it hides.
