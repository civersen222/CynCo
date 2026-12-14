# System notices, and a daily check for a newer llama.cpp

Date: 2026-12-14. Status: built, with its tests, and tried on a second engine with a scratch home (below). It has not run from the live daemon yet.

## What was asked

The owner, 2026-12-14: "We should be updating cuda etc regularly, we need to always stay on top of updates given the insane state of cyber right now." Then, about the finding that nothing in CynCo says a newer llama.cpp build exists: "For the one only check to see what would materially change with updating, surface it to me with pros and cons then ask if I want to update. I guess there needs to be some sort of system notifications sections where the system can send messages like this to me."

## What the owner can do afterwards

Open the dashboard's **Notices** tab, on the desk or the phone, and read what CynCo itself has to say. The number of notices still open stands on the tab, so it is seen from the Chat tab. A notice with a question is answered at the desk with one press, and stays answered across restarts. The first notices come from the build check: once a day the daemon looks whether the llama.cpp build a served model runs on is behind the newest one, and if something this PC uses changed in between, one notice quotes what, says what speaks for and against, and asks.

## Decisions that are the owner's

1. **Who may answer.** Built: reading at the read scope, so a paired phone sees the notices; answering from a client on this PC only, with the token the desk page holds. These are the two checks of the model switch. The alternative: a paired phone may answer too. A paired phone can already approve a Bash command, so the answer to a question would not be a wider power than it has; against it stands that later notices may ask for more than this one does. It is two conditions in `engine/dashboard/server.ts`: the address check of `/api/notices`, and `canAnswer`, which tells the page whether to draw the buttons.
2. **A new request to the outside, on by default.** Once a day the daemon asks GitHub's public API about `ggml-org/llama.cpp`. On, because the owner asked for the check. `LOCALCODE_BUILD_CHECK=off` ends it.

## What existed, and why it is not enough

- The chat's notice channel (`governance.alert`, `alertChatLine` in the page) is a line in whatever chat is open. It has no answer, no place to find it again, and is gone with the engine's replay buffer at a restart. Only the engine can write it, and the daemon is another process.
- The daemon's pages through ntfy reach the phone, are gone once swiped away, and carry no question except an approve or reject of a mission's recommendation, which is tied to that mission's ledger.
- The Missions tab's header lines show a state (a pause, the integrity latch), not a message. The Away tab lists what missions did.
- The watcher on the doorman finds things and takes no answer ("three answers to a finding" is not built, `docs/NOW.md`). This section could become the home of those answers later; nothing for it is built here.

## The mechanism

**The store** (`engine/notices.ts`) is a folder, `<CynCo home>/notices/`, with at most two files a notice, each with one writer. `<id>.json` is the sender's: its words. `<id>.closed.json` is how it ended: the owner's answer, or the sender taking the question back, with the notice as it stood then. One shared file would have needed a lock between the daemon and the engine, and a sender renewing its words while the owner answers would have lost the answer. Every write is a temporary file and a rename (`writeJsonAtomic`). The id makes a repeated notice one notice: posted again it is renewed in place, and once closed it stays closed.

An answer carries the time of the words it answers. If the sender has renewed them since the page read them, the answer is refused and the page shows the new words, so a yes is never kept for a text nobody read.

**The routes.** `GET /api/notices` and `POST /api/notices/<id>/answer`. The page asks when it connects, once a minute, and when the tab is opened. No frame on the socket: the writer is another process, so the engine would have to watch a folder to send one, and a notice is not urgent by the second.

**The page** sets every word with `textContent`. A notice quotes other people's commit titles.

**The build check** (`engine/daemon/buildCheck.ts`; its words in `engine/daemon/buildNotice.ts`) runs from the daemon's hourly housekeeping, at most once a day, remembered in the record the daemon already keeps of its pages (`daemon-paged.json`). It reads here: each `bin*` folder's `llama-server --version`, the rows of the model list, the owner's last choice of model, the architecture in the served file's header, the options `buildServerArgs` can give and the descriptor's `server_args`, the NVIDIA driver (`nvidia-smi`), the CUDA runtime's own description and bun's version. It reads at GitHub: the last 30 releases, the published security advisories, and the newest build's commit list.

What counts as a change that touches this PC is decided by words in the commit, and the heading of each group names the rule: words of a security or memory fault; "breaking change", or a title that takes something out of the server; an option CynCo starts the server with; the served file's architecture by name; chat templates and tool calls; the server and its libraries; CUDA. Code for other makers' cards, the server's web page, pictures and sound, conversion and the project's own tools are left out. Each title is quoted as the publisher wrote it, with its pull request number, and what is left out is counted. The notice says that none of the changes was tried with the model here.

What it does not do: download, edit a descriptor, qualify, load a model, or act on a yes. A yes is recorded, and the notice says that the update is then a sitting run by the owner or a session.

**When it stays quiet.** Nothing that touches this PC changed: no notice. An open question is renewed daily, never repeated. After any answer it rests for 14 days, because llama.cpp publishes several builds a day and would otherwise be behind again the next morning; an advisory published after the answer ends the rest at once. When the served model reaches the newest build with the question still open, the check takes the question back.

## The six questions

1. **What concrete problem.** The build the daily model runs on fell behind for eleven days and nothing said so; the owner found out because another model needed a newer one. And CynCo had no place to ask the owner anything outside a chat.
2. **Why the existing things are insufficient.** See above: none of them keeps a message, survives a restart, can be written by the daemon and takes an answer.
3. **What state, dependencies and failure modes it adds.** One folder of small files under the CynCo home; two routes; one daily set of requests to `api.github.com` (one for the releases, one for the advisories, one for each hundred commits behind, at most 30: three pages on the day it was built); one switch. No dependency, no process, no listener. GitHub not answering, refusing (an address without a token has 60 requests an hour) or answering something else is one line in the daemon's log, and the next hourly pass tries again. A notice file that cannot be read is named on the page and the others are shown. An answer that cannot be written is said on the page and the notice stays open.
4. **How it is verified.** `engine/__tests__/notices.test.ts` (the store), `engine/__tests__/dashboard/notices.test.ts` (the routes and their scopes on the real server, the page's functions), `engine/__tests__/daemon/buildCheck.test.ts` (the check against what GitHub answered on 2026-12-14; no test calls GitHub). On a second engine with a scratch home, 2026-12-14: the check, run as another process, wrote its notice while the engine ran; the page showed it with the count on the tab; "Yes, to b13267" was pressed; the engine was ended and started again and the notice was still answered. The phone's layout was looked at at 375 pixels: five tabs and the count fit, and there are no answer buttons.
5. **How it is disabled, recovered or removed.** `LOCALCODE_BUILD_CHECK=off` in the daemon's environment. Deleting a notice's files forgets it; deleting the folder forgets all of them, and the check asks again at its next run. Taking the feature out is the two `engine/daemon` files with their line in `main.ts`, the store, the route block and the page's section; nothing else reads the folder.
6. **Who maintains it.** The rules in `materialChanges` are the part that will age: a new prefix in llama.cpp's commit titles, or a new architecture. They are one table with a test over a recorded list. The page and the store need nothing.

## What leaves this PC

GET requests over HTTPS to `api.github.com`, with the User-Agent `build-check`, no token and no cookie. The addresses name the newest build, never the installed one: the commits between the two are the first (newest - installed) of the newest build's list, because llama.cpp numbers a build by the length of its history. How many pages are read tells GitHub roughly how far behind the asker is, and the requests come from this address; nothing else is in them. The commit that stands next in the list must be the one the installed binary names (`--version`), or the run ends without a notice, so nothing is quoted from a wrong range.

## Limits

- The rules read titles and texts. A change that matters and does not say so in its own words is only counted. The link to the whole list is in the notice.
- The security group is words, not a judgement: an overflow in a title may be a compiler warning. The publisher's advisories are listed apart and are the only thing called an advisory.
- A measured speed is shown only from another file's qualification record on a newer build, and is called not like for like.
- Whether a newer NVIDIA driver, CUDA or bun exists is not looked up, and the notice says so. llama.cpp's release names the CUDA version it was built for, which is compared with the runtime that is here.
- A yes updates nothing. The updater is not built.
- It checks llama.cpp for the models that serve (the owner's last choice, `default` and `daemon`). A model whose descriptor names no build runs on the pinned one, which is moved by hand (`LLAMA_CPP_BUILD`, F238). The embedding server's build, bun and Tailscale are not checked.
- A notice does not ring: it is found when the dashboard is open. Pushing one through ntfy would be a small addition, not made here.
