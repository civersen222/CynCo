# The web through a browser window of CynCo's own, and pages as text

Date: 2026-12-08. Status: built on branch `claude/web-through-a-browser`, with its tests and a by-hand live check on this PC; not yet run inside the live engine (that needs a restart, which is the owner's word).

## What was asked

The owner, on 2026-12-08: CynCo "seems to not be doing well searching the internet anymore", probably because sites block AI and programmatic searches; find out why and fix it, with a simple fix if there is one, or with what Claude's own browser does: open a search page, put the query in, look at the results, open one and read it.

## What the records showed

Every `WebSearch` and `WebFetch` call of the session journals (`~/.cynco/sessions`, 38 sessions, 247 calls, nearly all from November 2026):

| | calls |
|---|---|
| searches answered by DuckDuckGo | 60 |
| searches answered by Wikipedia's word matches only | 78 |
| searches answered "No results found" | 37 |
| searches answered by arXiv for a question that was not about papers | 4 |
| pages fetched that reached the model as raw HTML cut to its cap | 29 |
| pages fetched that were JSON or plain text (read properly) | 16 |
| fetches refused by the site (403) | 1 |

Two defects, neither of them a site refusing a fetch:

- **Search (F289).** The engine's request to DuckDuckGo is answered with a "prove you are human" page from the third search in a row. Reproduced on 2026-12-08 with eight queries from past sessions at the engine's own pace: results for the first three, then HTTP 202 and "Unfortunately, bots use DuckDuckGo too" for the other five. The engine read that as "no results", asked twice more, then fell back to Wikipedia without a word, and an automatic search counted Wikipedia as a general engine to begin with.
- **Reading (F290).** `WebFetch` returned the page's raw HTML and the tool runner cut it to its cap, so the model received the start of `<head>` and the last 300 characters, for every HTML page it ever opened.

## What was measured before building

From this PC's address, minutes after DuckDuckGo had challenged the plain request, four queries each:

| | DuckDuckGo | Bing | Google |
|---|---|---|---|
| the engine's plain request | human check | not tried | not tried |
| Edge without a window (`--headless=new`) | human check | results, unrelated ("Coolmath Games" for a local-LLM query) | human check |
| an ordinary Edge window, off screen | 10 results, relevant | 8 to 12 results, relevant | human check |

So the owner's idea is the fix, and it works with an ordinary window and nothing disguised.

## What the owner can do afterwards

Ask CynCo something that needs the web, as often in a row as the question takes, and get real results each time; and have it open a result and read the article. Seen to work on 2026-12-08, through the two real tools with the real Edge:

- the eight-query burst above: 8 of 8 answered by DuckDuckGo, about one second each after the first;
- five pages opened: the text of each began with its title and its article, none was cut by the runner, one that draws itself with scripts was read through the browser, and a second part was read with `start`;
- the guard, against the running dashboard: asked directly it answered 200; from inside the browser, navigation to `127.0.0.1`, `localhost`, `[::1]`, the tailnet address and the NAS, a script's `fetch`, a WebSocket and a script's redirect were each refused (16 refusals, none reached).

## The mechanism

`engine/research/CLAUDE.md` owns the detail. In short:

- **A browser window.** The installed Edge (or Chrome), with a profile of its own under the CynCo home, steered over the DevTools protocol on a loopback port, started on the first search or page that needs it and closed after five idle minutes. It navigates and reads; nothing clicks or types into a page. `WebSearch`'s automatic search asks it first (DuckDuckGo, then Bing); `WebFetch` uses it only when the plain request was refused, met a human check, or got a page that draws itself with scripts.
- **The web guard.** A forward proxy on loopback that is the browser's only route, loopback included. It resolves each name itself, refuses a host when any of its addresses is one `WebFetch` would refuse, and connects to an address it checked.
- **Pages as text.** One function turns HTML into the text a person would read (the main part of the page, no scripts, menus or markup), linear in the page. `WebFetch` hands it over in parts sized to the runner's cap, each saying where the next starts.
- **Honest search.** One general web search per query, not two; Wikipedia only as the last resort and marked; a search that could not run says so and why, apart from a query with no results.

## The six questions

1. **What concrete problem.** 115 of 178 searches gave nothing useful, and no HTML page was ever read. The numbers are above.
2. **Why the existing thing is insufficient.** The plain request is what DuckDuckGo refuses; no setting of it gets through, and making it look more like a browser would be a disguise. A SearXNG server is supported already but needs a service the owner does not run (and its own upstream engines are refused the same way); a paid or keyed search API needs an account. The browser needs neither: Edge is on this PC.
3. **What state, dependencies and failure modes it adds.** A browser process while the web is in use (Edge's usual few hundred MiB, an Edge button on the taskbar) and its profile folder `<CynCo home>/web-browser`; a loopback proxy and a loopback control port while it runs; the texts of at most 24 pages for ten minutes in the engine's memory. No package is added: the protocol client is the runtime's own `WebSocket`. Failure modes: no browser installed, a browser that does not start, both search sites asking for a human check, a site's layout changing under the result script. Each ends in the plain request or in a sentence that says what happened; none ends a turn.
4. **How it is verified.** 82 new tests without a browser: the page text (16), the guard against a real listener, counting connections (12), the driver against a stand-in control port (22), the automatic search and the plain DuckDuckGo request (16), the fetch tool (16), and the guards. The browser itself is checked by hand on this PC (above); CI has no browser, and a test that is skipped there would be a test that does not run.
5. **How it is disabled, recovered or removed.** `LOCALCODE_WEB_BROWSER=off` and a restart: search and reading go back to the plain requests, with the two defects above still fixed. A browser left running is asked to close by the next start. Removal: delete `engine/research/browser/` and `engines/browserSearch.ts`, take `browser` out of `WEB_ORDER`, and `WebFetch`'s fallback with it.
6. **Who maintains it.** The research package. What will need care: the two result-page selectors (`EXTRACT_RESULTS_JS`; a generic rule behind them reads any heading link), and Edge's own behaviour at start.

## Review triggers this change pulls, and the answers

- **A separately running process.** Yes: the browser. Owned from its start (`ownProcessTree`, and the engine's own Job Object above that), closed when idle and at engine shutdown.
- **An environment variable.** `LOCALCODE_WEB_BROWSER` (`off`, or a program's path).
- **Network exposure.** Nothing new listens beyond loopback. What the browser can reach is what `WebFetch` could already reach, the public web, and the guard holds it there against a page's own requests, which `WebFetch` never had to consider.
- **Autonomous authority.** The model can now cause a real browser to load a public page, scripts included. It cannot make it click, type, sign in, download (downloads are denied before any page opens) or reach a non-public address. Not in an unattended run: a run context switches the browser off.
- **A changed tool contract.** `ToolImpl.execute` gains an optional fourth argument, the result cap, so a tool can page itself instead of being cut. `WebFetch` loses `max_length` (which the runner overruled at 4,000 characters whatever it said) and gains `start` and `links`.

## What it does not do

- It does not answer a human check, and it does not ask Google, which challenged the ordinary window too.
- It does not click or fill in anything. A site that needs a sign-in, a cookie choice before its text shows, or a form is not read. A browser tool that acts on a page is a different decision, with the owner's yes on what it may submit.
- It does not make an unattended run's search better: there the plain requests serve, and DuckDuckGo still refuses the third search in a row, now said in words.
- It was not measured over days. DuckDuckGo or Bing may come to challenge the ordinary window after enough searches; the tool will then say so, and a SearXNG server or a keyed search API is the next step.
- `AddToKnowledge` still saves a web page through the projects package's own, simpler extraction (`engine/projects/extract/epub.ts`), which keeps menus; moving it to `pageToText` is in the backlog.

## What it costs to keep

About 900 lines of engine code in six files and as many of tests; the two selectors when a search site changes its page; one by-hand check after a change to the browser code.
