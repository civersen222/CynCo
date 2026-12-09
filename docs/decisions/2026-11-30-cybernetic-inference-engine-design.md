# Generating as a viable system: CynCo's own inference engine

**Date:** 2026-11-30 · **Owner:** civer · **Status:** design, second draft, approved by the owner on 2026-12-03 with the recommended options ("Go Ruth recommendations", read as: go with the recommendations), which include the order: the model-choice slices M1 to M3 first, this design's slice 0 beside them. Slice 0 is built (pull request 289, merged 2026-12-08; F300 to F302); slices 1 to 6 are not started.

The first draft was an engineering plan with hooks. The owner sent it back the same day: "the one thing i don't see in there is how this is a cybernetic system. in theory the s1-5 should be as recursive as possible throughout the system. i don't see that designed in here. let's rethink through the philosophical lense of the project and uphold stafford beer thought". This draft starts from the viable system and derives the engineering from it.

What the owner decided in conversation on 2026-11-30, and nothing more than this:

1. CynCo gets an inference engine of its own: "i want this whole thing to be as cybernetic as possible ... i wanted this to be the full feedback loop and leaving part of that to others seems irresponsible." Chosen knowing the advice against it.
2. Speed and pass rate both matter ("it would be both").
3. Of three ways to build it, loop first: our own decode loop on borrowed arithmetic, then our own arithmetic behind the same seam.
4. It is designed as a viable system, recursive at every level, in Stafford Beer's terms.
5. The recursion is the tree in the next section ("Yes, that tree").
6. More than one model (2026-12-03, the day Qwen4-35B-A3B was released): "make sure we can use this model, select different models easily in cynco and prepare for qwen4 27b". The harness side of that is its own design, `2026-12-03-model-choice-design.md`; what it changes here is the section "More than one model".

Everything else is the author's proposal. The choices the owner may want to make differently are listed at the end.

## Intent

Every viable system contains, and is contained in, a viable system. CynCo's documents say so in three places, and its code builds one node with no children.

The model, the part that does the thinking, has never been named as an operational unit. The manual, the README and the governance code call System 1 the tool executions or their outcomes. No document says which System 1 the model is. It is governed from outside, as a tool is: one command line down, five numbers back.

The intent is that the part of an agent that turns context into tokens, here called **generating**, becomes a viable system in its own right: its own operations, its own five systems, its own environment and identity, joined to the agent above it by the six vertical channels and by nothing else. For that, the code that generates has to be CynCo's own: first the loop that produces tokens (stage one), then the forward pass and the arithmetic under it (stage two).

In stage one a new model stays a download: the loop drives whatever the borrowed arithmetic can run. In stage two a model's forward pass becomes engine work, block kind by block kind. That cost is accepted with decision 1, and decision 6 shapes how it is paid (see "More than one model").

## The recursion

```
household (the boxes)
└─ this PC's CynCo (workloads: missions, chats, daemon tasks, apps)
   └─ a workload (its agents: main, sub-agents)        [a campaign sits here when there is one: its units are waves]
      └─ an agent
         ├─ generating     <- the system in focus
         │   └─ reasoning | answering | calling
         └─ acting (tool execution)
```

**The system in focus is generating.** One recursion up is the agent. One down are the phases.

**An agent has two primary activities.** Generating works in the token world: its environment is the context it is given and the model's own distribution. Acting works in the file system and the repository. The familiar agent failures (reading in circles, edit and test thrash) are oscillations between the two.

**The existing documents do not contradict the tree; each names System 1 at a different level without naming the level.**

| Document | Its System 1 | Level in the tree |
|---|---|---|
| `docs/decisions/2026-11-11-metasystem-design.md` | the engine, the daemon's jobs, the owner's apps | this PC's CynCo, seen from the household |
| `scripts/cynco-campaign.mjs`, `engine/vsm/missionInvariants.ts` | a mission wave | a campaign |
| `docs/cynco-self-orchestration-spec.md` | fresh worker sessions | a workload |
| `docs/MANUAL.md`, `README.md`, `engine/vsm/cyberneticsGovernance.ts` | the tool executions | an agent, naming only *acting* |

**Where the recursion stops.** At the phase. A phase is an operation with a small regulator of its own. Its parts are token steps, and a token step cannot maintain a separate existence, which is Beer's test. Nothing in this design claims a viable system below the phase.

**Systems are functions, not processes.** A process boundary is not a recursion boundary.

| Process | Hosts |
|---|---|
| The harness (Bun) | the agent's five systems; acting; the agent's end of the six channels; the transducers of the environmental channel (the prompt renderer and the output parser) |
| The new process, `cynco-infer` | generating's five systems and its phases; later, because streams share one card, the workload's coordination among sibling streams |

## Diagnosis: the pair agent and generating, today

Read from the source and from `~/.cynco/governance/governance.db` on 2026-11-30. The measurement scripts were throwaway; slice 0 replaces them.

### In Beer's measure

| | Value | Source |
|---|---|---|
| Actuality: what generating does | 83.6 tok/s | missions since 2026-11-07, 2,345 turns |
| Capability: what it could do now, with what it has | 119.6 tok/s | the README's benchmark of the same setup |
| Potentiality: what it ought to do with its constraints removed | 262 tok/s, a placeholder | another engine's published figure for this model on this class of card; not measured here |
| Productivity (actuality / capability) | 0.70 | |
| Latency (capability / potentiality) | 0.46 | |
| Performance (actuality / potentiality) | 0.32 | |

Before 2026-11-07 actuality was 34.8 tok/s over 121 hours of mission writing: productivity 0.29. Other measured facts the design rests on: in the turn loop of missions since 11-07, writing is 71.8% of the time, reading 5.6% and everything outside the model 20%; 95.7% of prompt tokens are reused from the cache; half of mission writing time is in the 9.3% of turns that write 3,000 tokens or more; 51 gaps of 5 to 30 minutes hold about 9 hours and are not traced.

### The six channels of the pair

The names are the library's (`vsm::VerticalChannel`).

| Channel | What carries it today | State |
|---|---|---|
| `S3Command` | Request fields, once per turn: temperature (±0.1 by variety, lower after nudges, 0.1 when stuck), the tool list, a forced tool choice, the output cap. Everything else is fixed when the server starts. | Reaches the unit only at a turn boundary. A command that is built is not delivered: the thinking cap for a stuck turn is sent by nothing. |
| `S2Coordination` | Nothing between generating and acting ("The main conversation has no S2", `docs/STATE-AND-VISION-2026-07-12.md`). Between sibling streams: one slot, so a side query evicts the main conversation, and `S2Coordinator` schedules sub-agents on a GPU reading that says nothing under llama.cpp. | Absent. |
| `S3StarAudit` | Nothing into generating. Acting is audited (contract verify, the tool-call audit). The model's output is taken at its word. | Absent. |
| `EnvironmentalInteraction` | The prompt in and the text out, both transduced by llama-server's template engine and parser. | The agent cannot inspect its own transducer: TypeScript never sees the rendered prompt or the raw output. |
| `S1UpwardVariety` | Five timing numbers per turn. Token probabilities at a price: 114 tok/s without, 44 with (`engine/missionEnv.ts`), so off in unattended runs. Guess-ahead counts and the stop reason are dropped. | Channel capacity below the rate of its source: the second principle of organization, violated and measured. |
| `AlgedonicAlerts` | A stream error, or the stall clock: 20 minutes to a first byte, 10 between bytes (F235). | No pain from inside a turn. No clock per level. |

### Generating's own five systems, today (inside llama-server)

| System | Today |
|---|---|
| S1 | The phases exist only as conventions in the text. One thinking budget, set at launch. |
| S2 | None. The stall of F235 happened at the boundary from reasoning to answering. |
| S3 | Launch flags, fixed for the life of the process. |
| S3* | None. |
| S4 | A guess-ahead head and an n-gram table, used as a speed trick. Nothing adapts them or reads their record. |
| S5 | None. Its identity is whatever llama-server does. |

Generating today is a servomechanism with one command line. It is not a viable system.

### One level up: what the pair needs of the agent and does not get

- **No resource bargain exists anywhere in the engine.** Budgets go down (the campaign's iteration and time limits, a sub-agent's fixed tier); nothing records a promise made against them.
- **The algedonic channel has no clock.** The library marks a high signal as delayed by 30 seconds; nothing reads the delay, so the signal goes out at once and no level is given time to answer it. The household design states the missing rule: a signal "goes to the responsible unit first, with a clock set per indicator, and upward only when the unit has not corrected it."
- **The tree is not in the code.** `new vsm.VSMNode('LocalCode')` is created once and never read. No node has children. `ChannelSet`, `checkCohesion`, `SystemInFocus` and `Environment` are used by nothing. A sub-agent builds a separate governance that reports into nothing.
- **Several of the agent's own organs compute results nothing applies** (S5's priority, the favour between S3 and S4, the autonomy checks; the axiom checks are shown on the dashboard and kept in the ledger, with one synthetic input, and nothing acts on them). A separate session, started at the owner's word on 2026-11-30, is wiring those. This design leaves the agent's own five systems to that work and to a design of their own, and fixes only the pair.

## The laws this design is held to

- **Recursive system theorem.** Generating gets its own five systems. It is not managed by its container's.
- **Requisite variety, absorbed where it arises.** Disturbances at token rate are regulated at token rate, inside the unit. Only what the unit cannot absorb goes up.
- **The three constraints on autonomy** (`constraints::check_autonomy`). A unit is autonomous except that it works within the intention of the whole, accepts System 2's coordination, and submits to System 3's automatic control. Everything else is its own decision.
- **The four principles of organization.** The second (a channel's capacity exceeds its source's rate) and the third (a transducer has at least the channel's variety) are measured here, not asserted. The fourth: no lag.
- **The good regulator.** A regulator carries a model of what it regulates. Generating's System 4 is, literally, a model of what the model will say.
- **The algedonic clock.** Each level has its own time to correct its own trouble before the level above hears of it.
- **Actuality, capability, potentiality** (`metrics::Achievement`), as above.
- **The purpose of a system is what it does.** Identity is checked from behaviour, not declared.
- **CynCo's own rule on mechanisms** (`AGENTS.md`): useful, correct, effective and hypothesis are four statements. A mapping onto Beer is a hypothesis until a prediction it makes has been tested. A law that has no measurable reading here is said to have none; no number is invented to satisfy it.

## Goals (observable)

1. **The tree is in the code.** The agent's node has generating and acting as children, and the six channel loads of each pair are on the status frame, with unmeasured capacities shown as unmeasured.
2. **A turn answered by the unit**, with the same words as before: byte-identical prompt, identical token ids under greedy sampling.
3. **The same speed on real work**, and missions run on it.
4. **The upward channel has the capacity of its source**: sensing costs 3% or less of write speed.
5. **A disturbance inside a turn is corrected inside the unit, within the unit's clock.** The agent hears of it only when it was not.
6. **No empty organ.** At every slice, each of the five systems and six channels is either working at this level or named as borrowed from the level above until a named slice.
7. **Every mapping has a prediction with a result.**

## Non-goals (stage one)

- Writing the forward pass or any GPU kernel (stage two, its own design).
- A viable system below the phase.
- Redesigning the agent's own five systems, or any level above the agent.
- Models outside the Qwen prompt family (the role markers, the tool-call form and the control-token ids that Qwen3.8 and Qwen4 share).
- Serving the owner's other apps, pictures and video in a prompt, the embedding server, Ollama, the busy fallback: unchanged.
- Removing llama-server. It stays selectable for as long as stage one lasts.

## Anti-goals (failure even if it "works")

- **Vocabulary over a plan.** An organ named in this document that has no behaviour, no measurement and no prediction.
- **Micro-management.** The agent selecting tokens, setting the guess window, or deciding when the unit saves state.
- **A second library, or a different structure at another level.** The same primitives and the same shape recur; only the content differs.
- **Invented variety.** A law "checked" on inputs that are not measurements.
- CynCo unusable or slower for the owner while this is built.
- A second process lifecycle beside `ProcessManager`.
- A speed or pass-rate claim without a baseline taken the same way.
- Anything listening beyond loopback; a run on the new engine without containment, audit and the latch behaving exactly as on the old.

## Constraints

- `AGENTS.md`, "How to change CynCo"; every item of `docs/POST-CHANGE-VERIFICATION.md`; the package `CLAUDE.md` is the owning document; F-numbers for failures closed.
- The review triggers are tripped on purpose: a separately running process, a protocol, a provider name, runtime dependencies, a new language in the repository.
- F131 (children die with the engine), F132 (grade the commit), F140 (refuse, don't crash), F91 (context, saved states and their memory are one decision), F235 (a silent stream is cut), F238 (the build is pinned).
- The cybernetics library changes upstream first (`C:\Users\civer\cybernetics`), as `engine/cybernetics-core/VENDORED.md` already requires.
- Every threshold in the unit is a named, logged, bounded parameter, as `GOVERNANCE_PARAMS` is in the harness. The unit's records are written so that they can train what regulates it later (the Level 4 goal).
- Nothing unattended may download. Zero failing tests.
- Kernel-level GPU work is where the author is least reliable from memory. Stage one writes none.

## Approaches

**For the engine as a whole** (decision 3): loop first, then the math (picked); from scratch straight away (nothing serves a mission for months, and the loop waits behind the kernels); start from another engine's source (inherits about 4,200 commits of someone else's decisions on a Windows build its own documents call untested).

**For the cybernetic structure** (decision 4):

| Way | What it is | Why or why not |
|---|---|---|
| Regulate from above | Every regulator stays in the agent's governance and reaches into the unit at token rate. This was the first draft. | Rejected by the owner. It is System 3 doing System 1's management: it denies the unit its autonomy and asks one level to absorb another's variety. |
| **Generating as a viable system** (picked) | The unit has its own five systems and environment. The agent sets terms, coordinates, audits and listens for pain, through six channels. | The recursion the project claims. Costs regulators in a second language and the discipline of keeping one library. |
| Recursion below the phase | Token steps, or the model's layers, as viable units. | Not claimed. Those parts cannot maintain themselves. To be looked at again when the forward pass is ours. |

**Inside the build**, three choices by the author:

- *The transducers of the environmental channel live with the agent, in TypeScript,* hand-written for this model and checked byte for byte against llama-server. The third principle is about exactly this boundary, and today the manager cannot see its own transducer. The alternative, a template engine inside the unit, keeps the template file as the single source and leaves the agent blind to what the model reads.
- *The channels run over loopback HTTP on the model port.* That port is the GPU arbiter today and the readers listed under "What the unit plugs into" ask it questions; they keep working unchanged.
- *`ProcessManager` gains a server-kind seam and manages both servers.* One lifecycle, not two.

## Decided design: generating as a viable system

Working names, the owner's to change: the node is `generating`; the process is `cynco-infer`; its source is a Rust crate in a new top-level folder `inference/`; its side of the harness is a new package `engine/infer/`; the provider name is `cynco-infer`. Below, "the unit" is generating.

### Its environment

In the library's terms (`vsm::Environment`), four domains:

- **The context**: the text it is handed each turn. Volatile where the prefix changes (compaction, pruning, a changed tool list).
- **The model's distribution**: what it is about to say.
- **The card**: memory, heat, other tenants.
- **Time**: the deadline in its terms.

### System 1: the phases

| Phase | Product | Its piece of environment | Its own regulation |
|---|---|---|---|
| Reasoning | private reasoning | the context | its share of the turn's tokens; a loop in its own text |
| Answering | text for the reader | the reader | length; the stop |
| Calling | a well-formed call to an offered tool | the tool schemas; what acting will accept | form (name, parameters, types); what is withheld |

Each phase is an operation with a small regulator of its own that holds the phase's terms and reports its own indices. That is the floor of the recursion.

### System 2: the timetable

Coordination is a shared convention, not a command.

- **The phase grammar**: the legal order of phases and what closes each. A phase that has spent its terms hands over by rule; it does not wait. The boundary from reasoning to answering is where F235 stalled.
- **Damping guess and reject.** The guess window narrows after rejected guesses and widens after accepted ones, so the unit does not thrash on restores. (Today the n-gram drafter saves a partial state before every long guess.)
- **Damping repetition** inside a phase.

### System 3: inside and now

- **The bargain with its phases**, each turn: tokens to reasoning against tokens to the answer or the call; how deep to guess; memory for saved states. Context size, saved states and their memory stay one decision (F91), and the decision is now made here.
- **Synergy**: one batch serving sibling streams (slice 6).
- **Accountability**: at the end of a turn, what was promised against what was done.

### System 3*: audit

Sporadic, direct, and bypassing the phases' own reports.

- **Exactness**: at random, a guessed span is decoded again without guessing and the token ids are compared.
- **State**: after a restore, a sample of the restored positions is re-read and compared.

### System 4: outside and then

The unit's models, each a regulator's model of what it regulates:

- **Of what the model will say next**: the guess-ahead head, the index of the context, and sources the level above labels (files read this session).
- **Of its own cost**: the memory model (`engine/llama/checkpointCost.ts` with its live calibration is already one) and a speed model per phase, which is what "capability" means in the indices.
- **Of trouble coming**: trends in entropy and in guess acceptance (the library's CUSUM): "this reasoning is looping", "guessing has stopped paying".
- **Of how volatile its context is**: how much of the prefix changes per turn, which decides when to save state.

System 4 proposes. System 5 decides against System 3.

### System 5: identity and closure

Identity, stated and then checked from what the unit does:

1. What I emit is the model's own distribution under the declared sampler and terms. Guessing, batching and restoring never change it.
2. I never emit what the terms forbid.
3. I never lose state silently. A re-read is reported with its cause and its cost.
4. I refuse by name. I do not degrade quietly.
5. I report my performance and my pain truthfully.

**The balance** between System 3 (write now, within terms) and System 4 (spend compute on guessing, saving and adapting) is the library's `balance_s3_s4`. Its inputs are measured: System 3's pressure is terms consumed against terms granted and time owed; System 4's is what guessing returned lately (tokens accepted per unit of compute spent) and the forecast volatility.

**Essential variables**: write speed against the promise; guess acceptance; compute wasted on rejected guesses; entropy in the calling phase; memory headroom; silent state loss (bound: zero); time to first token.

**Ultrastability**: when an essential variable stays out of bounds beyond the unit's clock, the unit steps to another retained configuration (the library's `UltrastableSystem`, which the harness already uses; a third retained table beside `session-feedback` and `mission-invariants`).

### The algedonic channel, with clocks

| Level | Its clock counts | When the clock runs out |
|---|---|---|
| A phase | tokens | generating's Systems 2 and 3 act |
| Generating | tokens | the agent's algedonic channel hears |
| An agent | turns | the workload (the mission driver, the daemon) hears |
| A workload | minutes | the owner's phone (ntfy, the latch; both exist) |

Pleasure travels too: sustained high acceptance asks for deeper guessing terms. Today's 20-minute stall clock stays as the outermost backstop, not the first notice.

### What goes up

Per turn and per phase: actuality, capability (System 4's speed model) and potentiality (set by the level above from outside measurements), giving productivity, latency and performance. Beside the indices: the turn's account (promise against actual) and exception reports. Raw detail stays in the unit, for audit and for the Brain tab.

## The pair: six channels, and what autonomy means

The protocol between the harness and `cynco-infer` is these six channels and nothing else.

| Channel | Carries | Direction, rate | Its capacity is measured as |
|---|---|---|---|
| `S3Command` | The terms of a turn: budgets (tokens, time, the share for reasoning), constraints (what may not be emitted, when to stop), bounds on sampling and on guessing. What, never how. The unit answers with a promise or a counter-offer. Intervention mid-turn is rare: stop. | terms down per turn; promise up | terms the unit honours per turn without breaking one |
| `S2Coordination` | The timetable shared with acting and with sibling streams: what is withheld now, when a tool is running, who decodes next. | both ways, on change | lag from a change to its effect, in tokens |
| `S3StarAudit` | Raw looks on demand: score rows, activation rows, the token ids of a span, the state inventory, an exactness check now. | down on demand, sporadic | looks per minute at 3% or less slowdown |
| `EnvironmentalInteraction` | The prompt in, as typed segments; tokens out. The product. | continuous | the transducers' fidelity: byte and token parity |
| `S1UpwardVariety` | The turn's account, the indices, exception reports. | up, per turn and on exception | the source rate it can report on at 3% or less slowdown |
| `AlgedonicAlerts` | Pain and pleasure: source, magnitude, which clock ran out. | up, at once | time from cause to arrival |

**Autonomy.** The unit decides everything about how tokens are produced, with three exceptions: the intention of the whole (its terms and its identity), System 2's timetable, and System 3's automatic control (the bargain and the audit). The agent does not select tokens, set the guess window or decide when state is saved.

**Authority is earned, one level down.** Each regulator inside the unit starts by reporting what it would have done, then advises, then enforces, on evidence. That is the rule of `engine/s5/ruleAuthority.ts`, applied to the unit. Until a regulator enforces, its function is borrowed from the level above, and the viability ledger below says so.

**The prompt is typed segments**, control tokens and text apart, and text is tokenized so that it can never become a control token. This is a deliberate difference from llama-server, which tokenizes one rendered string (to confirm in its source: whether text in a tool result that spells `<|im_end|>` is read as that token).

### Coordination with acting

The mechanisms that sit between generating and acting today (the read-loop gate, the doom-loop detector, the test nudge, tool gating) are the agent's System 2 in all but name. They are delivered as refusals after the act, or as rewrites of the prompt. In this design their output is an entry in the timetable: a withheld tool cannot be named in the calling phase, and the prompt is not rewritten. Acting tells generating when a tool is running (the card is idle for that window). Generating hands a completed call to acting before the turn ends.

### Sibling streams

Several agents of one workload share one card. Coordinating their streams is the workload's System 2 and 3. It is hosted in the unit's process because that is where the card is (slice 6).

## The same primitives at every level

- **In the unit:** the Rust core of the owner's library, vendored into `inference/vendor/` upstream-first and checked for drift, as `engine/cybernetics-core` is.
- **In the harness:** the TypeScript port, as now.
- **Agreement between them:** shared conformance vectors for every primitive both sides use (CUSUM, `Achievement`, the homeostat step, algedonic routing, channel utilisation), run by both test suites.
- **The tree in the harness:** the agent's node gains two children, generating and acting, and a `ChannelSet` for each pair, fed with measured loads. The node that is created today and never read becomes the root of the agent's tree.
- **What the library needs first, upstream:** the fields of `VSMNode` that are commented out (kill switch, autopoiesis, trend tracker, balance); the `System1` to `System5` traits, which the Rust core has and the TypeScript port does not; a clock on algedonic escalation (the SLA tracker measures a response time; nothing escalates on it).

## More than one model

Decision 6, and what Qwen4 showed on the day it was released (facts in `2026-12-03-model-choice-design.md`).

- **A change of model is a change of operation, not of management.** The unit's five systems, its channels and its terms stay. A model descriptor, kept beside the model's files, tells the unit what it is running: the files and shards, what stays in host memory, the native context, the block structure, the limits on reasoning and answer length.
- **The transducers are written per prompt family, not per model.** Qwen3.8 and Qwen4 share the role markers, the tool-call form and the control-token ids. They differ in data: the reasoning efforts accepted, how thinking is switched off, how tool results are framed. The renderer and the parser take those from the descriptor; each model has its own parity fixtures.
- **The unit is built against the newer llama.cpp.** Qwen4 needs build `b12969` or later, and there the three guess-ahead calls are in the public header. Parity is proved per model against llama-server of the same build. Qwen3.x under llama-server stays on `b9529`.
- **The seam to borrowed arithmetic is permanent.** Stage one's `Backend` was drawn as scaffolding to be removed. With models arriving every few months it is the thing that lets a new one run on the day llama.cpp supports it. Our own forward pass is then built per block kind and adopted model by model where it pays. Qwen3.8 and Qwen4 share the Gated DeltaNet block; they differ in attention (full against sparse with an indexer), in the mixture of experts and in the n-gram table.
- **This pulls against decision 1, and the owner should see it plainly.** Owning every layer for every model, and moving to each new model when it appears, cannot both be had at once. This design keeps the loop ours for every model from the first day and makes ownership of the arithmetic a per-model choice.
- **In Beer's terms** the world of models is a fast-changing domain of the environment of this PC's CynCo. Knowing what exists and what it is worth here is that level's System 4; which model serves which workload is its System 3. A better model also moves generating's potentiality, which is why that index is set from above.

## Predictions that can fail

Each is recorded the way H1 to H8 are (`engine/vsm/predictionTracker.ts`).

| | Law | Prediction | It fails if |
|---|---|---|---|
| G1 | Second principle | Sensing computed inside the unit costs 3% or less of write speed. | It costs 10% or more. |
| G2 | Good regulator | Guess acceptance is ordered: calling above answering above reasoning. | It is not; then terms for guessing per phase are pointless. |
| G3 | System 2 | Where acceptance is below 50%, an adapting guess window writes at least 5% faster than a fixed one. | It does not. |
| G4 | Algedonic clock | Of induced reasoning loops, at least 80% are ended inside the unit within its clock. | More than 20% reach the agent. |
| G5 | Coordination, not refusal | With withheld tools gated in the calling phase, "denied after emission" falls to zero and no prompt is re-read on a gating turn. | Either persists. |
| G6 | The bargain | After a week of calibration, the unit's promised write speed is within 15% of actual on the median turn. | It is not; then the promise is noise and is withdrawn. |
| G7 | The whole | Missions whose verify-first is fed by the unit's exception reports pass more often. | The ledger shows no difference. |

No reading is claimed for the law of cohesion or for the first axiom until both sides of each are measured quantities of the same kind. The existing checks in `cyberneticsGovernance.ts` are not a precedent: one of their inputs is synthetic (the "operational" variety is taken as half the environmental).

## How it is built

**What the unit plugs into in CynCo** (each traced in the plan, none assumed):

| Where | What it does today |
|---|---|
| `Provider` (`engine/provider.ts`) | `stream` must yield `message_start`, thinking and text deltas, `tool_use` blocks with JSON argument fragments, one `message_delta` with `usage.input_tokens` and a `TurnCost`, `message_stop`; errors thrown; a stall as `StreamStalledError` |
| `ConversationLoop.sideQuery` | raw `fetch` to the model port for compaction summaries, the reflector, advisors, vibe and the wizard |
| `/health`, `/props`, `/slots` readers | the process manager, the busy fallback, the idle unloader, the daemon's `modelServerAnswering`, the box reporter. These are the box level's own coordination and audit reads. |
| The model port as GPU arbiter | `portOwner.ts`, `ensureRunningLazy`, `gpu-busy.json` |
| Names that say `llama-server` | the daemon's `isGpuBusy`, `engine/apps/displace.ts`, `scripts/cynco-llama-sweep.mjs`, the dispatch's ready and fatal lines |
| Provider-name branches | `callModel.ts`, `conversationLoop.ts`, `main.ts`, the global `__llamaProcessManager` |
| Guards | `packageDocs`, the README env inventory, `containmentWiring`, `testFilesIncluded`, `typecheck`, `emptyCatch`, `protocolCoverage` |

**The borrowed arithmetic.** The unit loads `llama.dll` from the folder `resolveBinary` already picks, so both servers run the same kernels. The public header gives it: load, tokenize, decode, raw scores per position, copy and remove sequence state, save and restore state including the partial form, steering vectors, the guess-ahead context type. Three more calls drive guess-ahead: `llama_set_embeddings_nextn`, `llama_get_embeddings_nextn`, `llama_get_embeddings_nextn_ith`. At `b9529` they are exported but declared only in `src/llama-ext.h`, which calls itself work in progress; at `b12973` they are in the public header. They are bound by name and refused by name when missing. The drafting policy, the template engine and the output parser are C++ helper code outside the C API; the unit and the harness rewrite them.

**Rewind on this model.** The 48 recurrent blocks keep a state that cannot be cut back token by token. The library gives rollback snapshots for the last N tokens, N being the guess window; any longer rewind is a restore of a saved partial state (about 150 MiB plus 4 KiB per token) and a re-read from there. Every design choice about damping, saving and redirecting inherits this.

**The seam.** A Rust trait, `Backend`: load, tokenize, decode a batch and hand back score rows, the state calls, the rollback depth. Two implementers from the first slice: the DLL, and a scripted one (a small fixed vocabulary and scripted scores) so that every regulator in the unit is tested without a GPU, in CI.

**The transport.** 127.0.0.1 only, on the model port. A turn is one request whose answer is a stream of JSON lines, each tagged with its channel (product tokens, upward reports, algedonic signals, the closing account). Coordination, audit and intervention are requests of their own. `/health`, `/props` and `/slots` answer in the shapes their readers expect. The protocol has a version; a mismatch is a named refusal.

**The harness side** (`engine/infer/`): the prompt renderer for this model's template as CynCo patches it; a streaming parser from raw output to thinking, text and tool calls in the `<function=…><parameter=…>` form, which must hold when a tag is split across pieces; the `Provider` over the six channels; `ProcessManager` with its seam; a third name in `ProviderType`. Side queries for this provider go through `Provider.complete`; the two existing raw-fetch branches are not touched.

**Sampling.** The unit samples with the settings the live server reports in `/props` as its defaults, captured once as a fixture; ours must equal them. Whether token-identical output also holds with sampling on and a fixed seed is not promised; greedy is the bar.

**The binary** is built on this PC by a script and installed under `<cyncoHome>/bin-infer/` with a record of its commit and of the `llama.dll` it was built against. A missing binary is a named refusal at start.

**The process and the box.** The new process is started and classed as llama-server is: outside the box, never a workspace command, and listed so in `containmentWiring`. It writes nothing in the models folder. Under this provider an app CynCo took the GPU from is not answered meanwhile, and `engine/apps` says so.

## Stage one in seven slices

The model-choice design's slices M1 to M3 (descriptors and builds side by side, Qwen4 on this PC, a real switch and a picker) are proposed to come first: they need only llama-server and put the new model in the owner's hands within days. Slice 0 here needs no GPU and can run beside them.

Slices 0, 1 and 2 are in that order: nothing is comparable before 0 and nothing serves real work before 2. Then 3, 4, 5, 6 as proposed, because every regulator of slice 4 needs the sensing of slice 3, and because slices 3 and 4 are what decision 4 asks for. The owner may order 3 to 6 differently.

**Slice 0: see the pair** (on today's server; no new process). The agent's node gains its two children. The six channel loads of the pair agent and generating are measured from what exists and put on the status frame. `scripts/cynco-speed.mjs` prints generating's indices. The 51 long gaps are traced. *Shown by:* the command's output; a status frame on which coordination and audit read zero and the upward channel reads overloaded when token probabilities are on. *Depends on* the other session's pull request for the stop reason and the guess-ahead counts.

**Slice 1: the unit exists.** Our process answers a turn beside llama-server. One stream. The phases are tracked and each holds its terms; the reasoning budget is the first term, enforced by the phase's own regulator. No guessing. *Shown by:* at least 40 synthetic conversations rendered byte-identically to llama-server's `/apply-template`; our parser agreeing with the server's own parse of its greedy raw output; identical token ids from both servers on at least 20 greedy prompts; `streamToolcallProbe.ts` with no DROP; write speed without guessing at 97% or more of the server's; one chat turn with a tool call on port 19161 with the owner watching.

**Slice 2: the unit remembers and predicts.** Memory as the server does it (common prefix, rollback snapshots, saved partial states, state to disk). System 4's first models: the guess-ahead head, the n-gram index, the memory-cost model. System 2 damps guess and reject. System 3 makes memory and guess depth one decision. System 3* starts with the exactness audit, because identity item 1 stops being trivially true the moment the unit guesses. Lifecycle parity: lazy load, idle unload, `gpu-busy.json`, stall recovery, Stop within a second. *Shown by:* both benchmarks within 5% of llama-server measured the same day; a kill mid-conversation followed by a turn that reuses restored state; the containment acceptance's fake stage; one supervised mission in the box; one calibration reading that agrees.

**Slice 3: the unit senses itself and reports by exception.** Entropy, margin, guess outcome and phase per token, computed in one pass inside the unit. The library's CUSUM filters them. Exceptions and indices go up; raw rows are served on the audit channel. The thresholds tuned on the old top-8 estimate are re-read against exact values before any rule acts on them. *Shown by:* G1.

**Slice 4: the unit regulates itself.** Regulators for a reasoning loop, a runaway turn, a stalled phase boundary and collapsing acceptance, each earning authority in three steps. The unit's own algedonic clock, with escalation to the agent. The bargain with a promise. System 5's balance, the essential variables, the ultrastable step and its retained table. *Shown by:* each regulator on the scripted backend; G3, G4, G6; a week of "would have done" records read before any regulator enforces.

**Slice 5: coordination with acting.** The timetable: withheld tools gated in the calling phase with the prompt left alone; tool-running windows; a completed call handed over early; labelled sources for System 4. This gives the agent's System 2 its first real content. *Shown by:* G5, and write speed on edit-heavy recorded turns before and after.

**Slice 6: sibling streams.** More than one stream decoded in one batch; candidates forked by a state copy; a side query on its own stream so that the main conversation is not evicted. The card is nearly full with one stream, so the streams share one context pool and what does not fit is refused by name. *Shown by:* total tokens per second at two and four streams against one.

### The viability ledger

What performs each function at the level of generating, slice by slice. "Borrowed" means the level above does it. "Gap" means nothing does; the number in brackets is the slice that closes it. "=" means unchanged from the slice before. The algedonic channel is the row "Algedonic".

| Function | 0 | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|---|
| S1: phases with their own terms | conventions in text | unit | unit | unit | unit | unit | unit |
| S2 | gap (1) | phase grammar | + guess damping | = | + loop and boundary damping, earned | = | + among streams |
| S3 | launch flags | terms enforced, no bargain | + memory and guess depth as one decision | = | + bargain with a promise | = | + among streams |
| S3* | gap (2) | gap (2) | exactness and state audits | + raw looks from above | = | = | = |
| S4 | a speed trick | gap (2) | guess-ahead, cost model | + trends | + proposes adaptations | + labelled sources | = |
| S5 | gap (1) | identity 2 to 4 | + identity 1, audited | + identity 5 | balance, essential variables, ultrastable step | = | = |
| Algedonic | the stall clock | errors; the agent's clock (borrowed) | = | exceptions go up | the unit's own clock; escalation | = | = |
| `S3Command` | request fields | terms | = | = | terms and promise | = | = |
| `S2Coordination` | gap (5) | gap (5) | gap (5) | gap (5) | gap (5) | the timetable | + streams |
| `S3StarAudit` | gap (3) | gap (3) | gap (3) | raw looks | = | = | = |
| `EnvironmentalInteraction` | the server's transducers | ours, typed segments | = | = | = | = | = |
| `S1UpwardVariety` | five numbers | the turn's account | + the guess record | indices and exceptions | + promise against actual | = | = |

## Becoming the default

1. **Beside** (slice 1): a second engine only. No mission.
2. **By choice** (slice 2 on): a profile selects it. The ledger row names the engine and its build.
3. **Default**: the owner's yes, asked once, when the ledger shows, over at least 20 missions on the new engine against the last 20 of the same kind on llama-server: pass rate not worse, wall clock not worse, no stall or crash caused by the engine. Before that yes, one more decision goes to the owner: what an app CynCo took the GPU from gets while CynCo's model is loaded, since the unit does not speak the API the apps use.

llama-server stays selectable until stage two is done.

## Stage two, in outline (its own design, later)

The operation itself becomes ours. The boundary between the loop and the borrowed arithmetic is a transducer of low variety: the unit cannot see or regulate depth, precision or activations except through a patch. Our own forward pass for this one model replaces the DLL behind `Backend`, one block kind at a time (the recurrent block, the attention block, the feed-forward part, the head, the guess-ahead block), each checked layer by layer against the borrowed one. Then our own NVFP4 kernels. For a model whose block kinds are all ours, no llama.cpp code is left on the path from the governor to the card; for a newer model the borrowed backend serves until its block kinds are done ("More than one model"). Whether anything inside the forward pass is a unit in Beer's sense is asked then, not assumed now.

## What it adds, and what it costs to keep

| Question (`AGENTS.md`) | Answer |
|---|---|
| What concrete problem | The model is governed as a tool: five of six channels to it are absent or starved, it has no management of its own, and the loop that produces tokens is not CynCo's. |
| Why the existing thing is insufficient | llama-server's loop is reachable only through its HTTP API. CynCo's patch to it is already 201 lines over seven files, and moving builds is recorded as a project (F238). |
| State, dependencies, failure modes added | A Rust crate and its dependencies; the library vendored a second time, in Rust; a binary built on this PC; a protocol; a renderer and a parser that can drift from the model's template; three calls bound from a header marked work in progress; regulators that can be wrong at token rate. |
| How verified | Byte and token parity; the two benchmarks; the scripted backend in CI; conformance vectors across the two ports of the library; the containment acceptance; a supervised mission; the predictions G1 to G7; the ledger. |
| How disabled, recovered, removed | The provider name. With `llama-cpp` selected nothing of it runs. Each regulator has its own authority step. Removing it all is deleting `inference/`, `engine/infer/` and one provider name. |
| Who maintains | CynCo's owner and whoever works in this tree. Nobody upstream. |

Cost to keep: a second language in the repository; a CI job for the crate; the library kept in step in two languages; a renderer and a parser to redo for each new model; a re-check of the three bound calls at every move of the llama.cpp build.

## Risks and unknowns

- **This could still become vocabulary.** The guard is the viability ledger and the predictions: an organ without a behaviour, a measurement and a prediction comes out of the design.
- **Regulators inside the unit cost compute at token rate.** G1 covers sensing; each regulator of slice 4 is measured the same way.
- **The library is not ready to carry a tree.** `VSMNode` has fields commented out, and the two ports differ. That work lands upstream first and is not small.
- **The cause of the 60% sensing cost is read from source, not measured.** The server sorts the whole 248,320-token vocabulary per token to report probabilities (`get_token_probabilities`). If the cost is elsewhere, G1 may fail.
- **The three guess-ahead calls.** If they cannot be driven as the server drives them, guess-ahead through the DLL is not reachable and that model of System 4 moves to stage two. Upstream also has open reports of guess-ahead failing on Qwen4's architecture.
- **Two builds of llama.cpp at once.** The unit on the newer build and Qwen3.x's llama-server on `b9529` are compared only like with like; a number measured on one build says nothing about the other.
- **The potentiality figure is someone else's number.** Until it is measured here, latency and performance are placeholders.
- **The tool list is rendered as JSON by the template.** Matching the server's formatting byte for byte is fiddly; the fixtures decide.
- **Real-model checks need the 5090**, which the live model fills at 31.6 of 32.6 GB.
- **The long gaps in missions are untraced.**

## Decisions for the owner

1. **Make this the current objective in `docs/NOW.md`?** The wakefulness proofs still owed would move to the backlog. *Recommended: yes.*
2. **Downloads.** The unit needs Rust crates from crates.io: the library's own (`serde`, `serde_json`, `chrono`, `uuid`, `thiserror`), a small HTTP server (`tiny_http`), and either `libloading` or none. The exact list is shown before the first fetch; nothing is fetched without a yes.
3. **Changes to your library, upstream first.** The work proposes changes in `C:\Users\civer\cybernetics` (the node's missing fields, the system traits in the TypeScript port, an escalation clock). *They are yours to accept, one by one.*
4. **The order of slices 3 to 6.** *Recommended: sensing, self-regulation, coordination with acting, sibling streams.*
5. **The potentiality figure.** Keep the published 262 tok/s as a labelled placeholder, or measure it here in one sitting (a download of about 16 GB and the GPU for its length). *Recommended: placeholder.*
6. **The typed-segment prompt**, a deliberate difference from llama-server. *Recommended: yes.*
7. **GPU sittings.** A real-model check of the unit unloads the live model for its length. *Proposed rule: announced before it starts, never during a mission or a daemon task, never without the owner's word for that sitting.*
8. **The bar for becoming the default**: 20 missions each side, not worse on pass rate and wall clock, no engine-caused stall or crash. *The owner's to set.*
9. **The names**: `generating` and `acting` for the nodes; `cynco-infer`, `inference/`, `engine/infer/`.
10. **A CI job** that installs Rust and runs the crate's tests on the scripted backend, advisory at first.
11. **Ownership of the arithmetic, per model.** With several models in play, stage two is built per block kind and adopted model by model, and the borrowed backend stays for new models. *Recommended: yes; the alternative is to stay on one model until its forward pass is ours.*
12. **The same exercise one level up.** The agent's own five systems were found largely unwired. After the wiring session reports, a design of the agent as a viable system, with this pair as its first working channel set. *Recommended: yes, as the next design, not inside this one.*

## Left to the builder

The crate's layout, error types and thread model; the HTTP and DLL-loading libraries within decision 2; the field names of the protocol; how token batches are flushed; the fixture formats and the capture script; how `ProcessManager`'s seam is cut; how each channel's load is counted on the status frame; the clocks' first values and the parameters' names and bounds; how the unit reports saved-state sizes so that the checkpoint calibration keeps working; the test names.
