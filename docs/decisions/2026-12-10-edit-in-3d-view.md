# Edit a model in the 3D view, and CynCo writes it into the design

Date: 2026-12-10. Status: approved by the owner on 2026-12-10 and built (branch `claude/edit-in-3d-view`). The build plan was `docs/superpowers/plans/2026-12-10-edit-in-3d-view.md` (not kept in the repository). Owner's words (the skee-ball chat, same day):

> "I think what would actually make this incredibly innovative and potentially THE AI enabled 3d model maker if we can make it correctly would be for me to not only click on the 3d render of the model part and delete them, but if I could add pieces, rotate them, change their positions etc. and have it translated back by the llm into code and have the 3d model redrawn after an audit to make sure its feasible for printing."

## 1. Intent and why

The owner makes printable models by talking to CynCo in a project chat. When CynCo gets a part wrong, the owner today has two tools: words ("the back board is completely wrong") or the 3D view's Remove (F258), which can only take a part away. Words are a poor way to say "this board, 5 mm further back and leaning 3° more": the model cannot see, it guesses which part is meant and how much, and in the skee-ball chat of 2026-12-10 it took many turns and still missed. Showing is exact.

So: in the 3D view the owner moves, rotates, resizes, copies and adds pieces with their own hands. The view shows the result at once as a preview. When they press **Apply**, the edits go to CynCo as one turn of the chat with exact numbers. CynCo writes them into the design the way a person who knows the design would: by changing the named numbers the design is built from (`board_x = 488` becomes `493`), not by wrapping a part in a `translate()`. MakeModel builds it. The engine then checks two things: did each part land where the owner put it, and does the model still print. The view redraws. CynCo fixes a miss in the same turn or asks.

The point is that the owner's hands give the "what" exactly, and the model gives the "how it belongs in the design". The engine's check means neither can drift unnoticed: "I moved it" is never said of a part that did not move.

## 2. What the owner can do afterwards (acceptance)

Each of these is seen in a browser on the desk, against the owner's own skee-ball project, on the phone engine, after the change is merged and the engine restarted. The model is Qwen4 NVFP4 (profile `qwen4-nvfp4`) as served today.

1. **Move and rotate.** In `skeeball-mini`'s 3D view, click the scoring board (part 27, line 181, today 488.8 to 520.9 mm along X), drag it 5 mm along X, rotate it 3° about Y. The board moves on screen as it is dragged and the panel lists the two edits. Apply. The chat shows the owner's turn ("▶ Apply 2 changes from the 3D view") and CynCo works; afterwards `board_x` and `board_tilt` in the design have changed and no `translate(`/`rotate(` was wrapped around line 181. MakeModel's answer says both edits landed, and with what error. The view redraws with the board in its new place; the panel marks the two edits as landed.
2. **Copy, add a shape, add by description.** Copy a part and drag the copy; add a cylinder of a typed size as a solid and another as a hole; click a spot and describe a piece in words. After one Apply each is in the design and in the redrawn view where it was placed (the described piece near the clicked spot).
3. **Resize.** Stretch a part along one axis by a typed amount; after Apply its box has that size.
4. **A miss is named.** When an edit did not land (CynCo changed the wrong number, or the part moved half as far), MakeModel's answer names it with the numbers ("the scoring board moved 0.0 of 5.0 mm along X"), CynCo tries again in the same turn, and if it ends the turn with an edit still missed, the panel shows that edit as missed in red.
5. **What came along is shown.** When a part tied to the moved one moved too (a rail measured from the board), the answer lists it as "came along" and the view outlines it.
6. **Print problems are named.** An edit that makes a print check worse (a check that passed now fails, one more separate piece, more overhang: §6.6) gets a line in the answer that names it; CynCo says it and does not silently undo the owner's edit. For a whole that print files load (the skee-ball machine), the answer names the print files that hold a changed piece, and CynCo builds them, so their own print checks run.
7. **Undo last apply.** One button puts the design back exactly as it was before the last Apply (the file's hash is the earlier one) and redraws; pressed again it goes back one more Apply.
8. **On the phone.** The same edits can be made by typing numbers into the panel's boxes, with no dragging, and applied.
9. **Nothing else changes.** Remove, Bring it back and "Ask CynCo to change it" work as before; a model with no traced parts (a shape from a picture, a mesh) shows the view as before with no editing offered.

## 3. Goals, non-goals, anti-goals

**Goals.** Move, rotate, resize, copy and add (a plain shape as solid or hole, or a piece described in words) in the 3D view, staged with a live preview, applied as one chat turn; CynCo writes them as the design's own numbers; the engine checks each against the owner's placement and runs the existing print checks; the view redraws with the result; undo per Apply; desk and phone.

**Non-goals (this slice).**
- Editing a mesh's shape: no pulling vertices, no sculpting, no bending. A part moves, turns, stretches, is copied or is added; its shape is the design's.
- Editing a model that is not a design (a shape from a picture, an `.stl` or `.3mf` read in). Those have no statements to edit.
- Editing several models at once, or across files: an edit is made in the view of one design and applies to that design. A print file that `use`s the whole shows its pieces as whole parts; editing there moves a piece on the plate. Changing a piece's insides is done in the whole's view.
- A preview that knows about the design's ties. The page cannot run OpenSCAD: it moves only what was dragged, and what comes along is shown after the build.
- Starting a print (never; `docs/decisions/2026-11-27-3d-printing.md`).

**Anti-goals (a failure even if it works).**
- A design file filling up with `translate()`/`rotate()` wrappers that fight its named numbers.
- "Done" said of an edit that did not land, or the wrong part moved and called right.
- The owner's staged edits lost by a reload, a reconnect or the phone's wake.
- CynCo "fixing" a print problem by quietly undoing what the owner did.
- The view getting slower to open or heavier for a model nobody edits.
- A second way of editing a design that bypasses the chat's history: the chat always knows what changed.

## 4. Constraints the design must keep

- **The design file is the truth, and the chat writes it.** Edits reach the file only through CynCo's own Edit/Write and MakeModel in a visible chat turn, or through the engine's undo, which tells the chat as Remove does (`noteChange`).
- **Nothing a model wrote is trusted further than it is checked.** `parts.json`, `<name>.parts.stl`, `report.json` and any new sidecar lie in folders the chat model can write (`engine/print3d/CLAUDE.md`, "The table can be a file the model wrote"). The Apply has to take part ids, statements, boxes and triangles from the table and the parts mesh (there is no other copy: the build's work folder is removed, `build.ts:202`), so it cross-checks them (§6.3, step 1); the check after the build uses the build's own trace, in memory, never a file. A forged file can at worst make the check report wrongly, which the owner sees; it can never make the engine write outside the project. The page writes everything it is answered as text, never HTML.
- **One build per project at a time** (`partsApi.ts`'s `building` set), and nothing is applied while a turn runs in that project's chat (`ProjectsDeps.turnBusy`).
- **MakeModel's answer stays under `ANSWER_BUDGET`** (3,600 characters) with what decides the next step first (F272).
- **The project prompt is byte-stable** (prefix cache); a new line is static text.
- **The routes are at the inference scope** like every project route (a paired phone may apply, as it may Remove).
- **The page has no libraries** and draws with its own WebGL; at most four live viewers.
- **No new runtime dependency, process, environment variable or protocol frame type** unless named below with its reason.

## 5. Approaches (the owner picked 1)

1. **A chat turn, checked by the engine (picked).** Apply posts the edits into the chat as the owner's turn. CynCo edits the design with its ordinary tools and builds with MakeModel; MakeModel knows the staged edits and says, in the same answer, whether each landed, so CynCo can fix a miss before it answers. CynCo has the whole conversation: it knows `board_x0 = 20` is what leaves the 14 mm ball passage and can warn or ask before closing it. Cost: the owner waits one normal turn, and the chat gets longer.
2. **A quiet background edit.** Apply goes to the engine, which asks the model for only the code change (file and edit list, no chat), builds, checks, retries up to three times and redraws; the chat is told afterwards. Faster and quieter, but the model does not know why the numbers are what they are, cannot ask, and a described piece suffers most.
3. **The engine writes it without the model.** Wraps the part's line in `translate`/`rotate` (as Remove adds `*`) and rebuilds in seconds. Always exact, but the file fills with wrappers, tied parts do not follow, and a described piece still needs the model. It is what the owner asked not to have.

Why 1: the owner asked for the model to do the translating, and it does that best knowing the design's reasons; the engine's check is what makes it trustworthy. The owner also chose, earlier the same day, **stage then apply** over applying each edit on release (one wait per batch, several edits at once, CynCo sees them together), and **all three ways of adding** a piece.

## 6. The design

### 6.1 The loop, end to end

1. The owner opens a model's 3D view in a project chat (a `Model3D` CynCo showed). The page already loads the parts mesh and table (`GET …/models/parts`), so it has every part's triangles and statement. It must also keep each part's box and triangle count, which `genuiPartsView` drops today (`index.html`, the "Model3D parts" section), and each statement's hinge (§6.2, Rotate), which the route adds.
2. They click a part; the panel shows its line as today and, beside Remove, the edit buttons. They make edits; each is previewed at once and listed under **Staged**.
3. **Apply** sends the staged list to a new route. The engine checks it against the design as it is on disk, records it, commits the design as it is (the undo point), and starts the chat turn with a text it composes from the record. The page echoes the turn in the chat and locks the staged list as "Applying".
4. CynCo reads the turn, edits the design, calls MakeModel. MakeModel, building a design that has an open Apply, checks every edit against the new build, writes the outcome into the record, and puts it first in its answer. CynCo fixes what missed, or explains and asks. The turn ends.
5. The view reloads (the page asks the parts route again when the turn ends, and the route now also answers the record): the model as built, each edit marked landed or missed, parts that came along outlined, new print problems listed. The staged list empties.
6. **Undo last apply** at any time when no turn runs: the design is put back from the undo point, built, the chat told.

### 6.2 In the view

**Selection.** A click picks a part as today (`genuiModelPick`). A part can be edited when it has a statement in this design (`own` or a call in `within` it belongs to); a part with none (inside an included file) says why the edit buttons are off. A part that is made inside a module used by several calls is edited as **this one** (the instance clicked); the panel says how many parts the line makes, as Remove's button does.

**The edits.** Every edit is in the plate's own coordinates (millimetres, degrees), the frame MakeModel measures in.

| Edit | On screen | Typed (desk and phone) | Snaps (desk drag) |
|---|---|---|---|
| Move | three arrows (X red, Y green, Z blue) from the part's box centre; drag one | along X / Y / Z, mm | 1 mm; Shift 0.1 mm |
| Rotate | three rings round the part's hinge (below); drag one | about X / Y / Z, degrees | 15°; Shift 1° |
| Resize | a handle on each face of the part's own box (turned with the part); drag one | length / width / height of the part's own box, mm (the opposite face stays put) | 1 mm; Shift 0.1 mm |
| Copy | the copy appears 10 mm along +X from the original, selected, then moved like a part | the same boxes as Move, for the copy | as Move |
| Add a shape | Add ▸ Box / Cylinder / Wedge, as **Solid** or **Hole**; it appears standing on the surface that was last clicked (on the plate if none), selected | its size (box X×Y×Z; cylinder diameter and height; wedge X×Y×Z, rising along +X), then Move/Rotate as any part | as Move |
| Add by description | Add ▸ Describe…; click a spot on the model; a pin marks it; type what goes there | the words, up to 500 characters; the spot's coordinates are shown | — |

A wedge is the plain ramp: a box cut on its diagonal, low at −X, full height at +X. Several edits of one part compose in order (a move then a rotation); the preview applies the list in order. A shape added as a hole is drawn translucent red; its cut is made only by the build.

**The hinge, and the part's own box** (the owner's choice, after the builder check). A part turns the way its design turns it, so that the preview is what the build will be and CynCo changes one number. The scoring board's statement is `translate([board_x, board_x0 + board_w/2, 32]) rotate([0, board_tilt, 0]) …`: `board_tilt` turns it about its foot at Z = 32, not its middle, and a turn about the middle would leave it about 3.3 mm further along X and 1.1 mm lower than `board_tilt` puts it (worked out from part 27's box by the builder check), which CynCo could only match by moving the base the design deliberately sank into the slab. So:
- A statement's **hinge** is where the first `rotate` of its chain sits: the frame its statement is drawn in (the module calls around it) times the translations before that `rotate`, applied to the origin; its axes are that frame's. The tracer already multiplies the tree's matrices (`traceDump`, `parts.ts`); it records, per statement, the hinge point and axes in plate coordinates, and `parts.json` carries them. A statement with no `rotate` in its chain has no hinge: its part turns about its box centre, and CynCo adds the rotation (the turn text says where its middle is).
- A part's **own box** is its triangles' box in the frame after its chain's last `rotate` (for the board: across it, up it, through it). Resize stretches that box, which is what the design's own sizes measure (`board_h` is the board's height along its lean, not the plate's Z). A part with no `rotate` in its chain has the plate's box as its own.
- The hinge is drawn as a small dot while the rings are shown. When the trace cannot say (a tree line it does not read), the part turns about its box centre and the panel says why.

**The preview.** The page moves the part's own triangles in its copy of the mesh and draws them in a highlight colour, with a faint outline of the part's box where it was. A moved hole moves only its walls (the faces it cut): the page cannot re-cut the solid, so the old opening stays visible until the build; the hole's new place is drawn as an outlined box. What would come along is not previewed (the page does not know the design's ties); that is shown after the build.

**The staged list.** One row per edit, in words, with an undo for that row: "Scoring board (line 181): 5 mm along X", "Scoring board: 3° about Y", "New cylinder ⌀8 × 12 (hole) at 402, 60, 20", "Here (402.1, 61.0, 34.5): a ledge to stop the balls". **Clear** removes all. At most 20 edits per Apply; the 21st is refused with that number.

**Kept across reloads.** The staged list is kept in the browser's local storage under the project, the model and the design's hash, so a reload, a reconnect or the phone's wake does not lose it. When the page next opens the view and the design's hash is no longer that one (CynCo or the owner changed it), the list shows "made on an earlier version of the design" and offers only Clear: an edit's numbers are relative to a model that is gone.

**While a turn runs.** Staging is allowed while CynCo answers something else; Apply is refused (the button says "CynCo is answering: Apply when it is done"), because CynCo may be editing the design the edits were made on. While the Apply's own turn runs, the list is locked and reads "Applying: CynCo is on it".

**After the build.** Each row gets its outcome: landed (with the error, "within 0.2 mm"), missed (the numbers), could not be followed (the part is gone or could not be told apart), not built yet (the turn ended without a MakeModel of this design). Parts that came along are outlined in yellow and listed under the rows; new print problems are listed under them. The outcome stays on the view until the next Apply or Undo.

**Undo last apply.** A button under the list, shown when the record holds an Apply that has not been undone. Its label says when: "Undo last apply (14:02, 2 changes)". It asks once ("Put the design back as it was before your Apply at 14:02? Anything changed since, by you or CynCo, is undone too.").

### 6.3 The Apply route

`POST /api/projects/:slug/models/edits` with `{ model: <the .stl path>, chat: <the chat file the page shows>, sha256: <the design hash the page staged on>, edits: [...] }`. In `engine/print3d/` beside `partsApi.ts` (a new file `editsApi.ts`), mounted by the dashboard like the two parts routes, inference scope.

The engine, in order, refusing by name with nothing written:
1. The project exists, the model path passes `projectModelPath`, and `parts.json` and `<name>.parts.stl` are there, regular files really inside the project, and readable. The design the table names is read through `readProjectFile`. The table and the mesh are then held to each other and to the design: the design's hash is the table's; the mesh's triangle count per part number is the table's `triangles` for that part; each part's faces in the mesh have the table's box (0.01 mm); no part number in the mesh is missing from the table. Anything else is "the 3D view's files do not match the design: build it again" (409). This is the only place the Apply trusts those files, and it is why: tracing the design again inside the request would take three OpenSCAD runs on the 521 mm machine.
2. The design's hash on disk is the page's `sha256` (else 409, "the design changed since you staged: …").
3. The engine holds this project's chat, and the one the page names (a new `ProjectsDeps` hook, `heldChat(slug)`, wired in `engine/main.ts` to `loop.currentProject()`: `turnBusy` cannot say this, since it answers "not busy" when another project or none is held); no turn runs in it (`turnBusy`); no build of the project runs (`building`). (409 each, with the reason: "open this model's chat first", "CynCo is answering", "a build is running".)
4. Each edit is well formed: a known kind, a part id that is in the table and has a statement, finite numbers inside bounds (a move up to 1,000 mm along each axis, a rotation of −360 to 360°, a size from 0.2 to 1,000 mm, a description 1 to 500 characters), at most 20 edits. The bounds are sanity bounds, not the plate: the skee-ball machine is 521 mm long and eight of its parts 280 mm, and whether a thing fits the plate is MakeModel's check. (400, naming the edit.)

Then it:
5. Computes, from the table and the parts mesh as checked in step 1, each edit's **target box** (§6.6), and a snapshot of every part before the edit (id, statement identity, box, own box, triangle count), the print numbers of `report.json` before (§6.6, "New print problems"), and which print files load this design (§6.6).
6. Commits the design and the notes as they are (`ensureHistory`, `commitHistory`, message "before 3D-view edits <id>") and reads HEAD through a new `history.ts` function, `headCommit(dir)` (`commitHistory` answers only `{ ok }` and commits nothing when nothing changed; then HEAD already holds the design). The undo point is that commit, kept only when `fileAtCommit` (§6.7) reads back the design's exact bytes from it; otherwise, or on a history failure, the Apply goes ahead and the record says Undo is not available for it, and why.
7. Writes the record (§6.8) and one dated line in the notes file ("2026-12-10 14:02 the owner applied in the 3D view: …"), and commits the notes (a second commit, after the undo point), as `switchPartApi` does.
8. Starts the turn through a new `ProjectsDeps` hook, `applyEdits(slug, chat, echo, text)`, which `engine/main.ts` wires to a new `ConversationLoop` method: if the loop still holds that chat and is idle it starts the turn (`handleUserMessage` with `uiAction: true`, so a coding chat's contract rules do not apply) and answers true; otherwise it answers false and starts nothing. It does not share the click queue: a queued click is dropped when the chat is switched (`conversationLoop.ts`, the `pendingUiActions = []` in `startProjectSession`), which would leave an Apply recorded and never sent. On false the route removes the record entry it wrote and answers 409 "CynCo started answering: Apply again when it is done". The turn's user message is the echo line then the text (§6.4), so a reopened chat reads the same.
9. Answers 200 with the record's id and the echo; the page draws the echo as the owner's bubble (as `sendUiAction` does) and locks the list.

No new frame type: the turn's frames are the ordinary ones; the page learns the outcome by asking the parts route again when the turn ends.

### 6.4 What CynCo reads

The engine composes it, inside 6,000 characters. Example, for the first acceptance step:

```
▶ Apply 2 changes from the 3D view
[3D-view edits e7c1] The owner moved parts of models/skeeball-mini.scad in the 3D view and pressed Apply. These are exact: make each of them in the design now, then build with MakeModel, which checks each one against where the owner put it.
1. Scoring board — part 27, line 181 in head_piece(): translate([board_x, board_x0 + board_w/2, 32]) rotate([0, board_tilt, 0]) rotate([90, 0, 90]) linear_extrude(6) board_2d();
   move +5.0 mm along X. Box now X 488.8..520.9 Y 20.0..124.0 Z 30.8..159.2; target X 493.8..525.9 Y 20.0..124.0 Z 30.8..159.2.
2. Scoring board — the same part, after 1:
   rotate +3.0° about Y round its hinge, where the statement's rotate([0, board_tilt, 0]) sits (X = board_x after edit 1, Y 72.0, Z 32.0). Target box X …; Y …; Z ….
How to write them: change the named number that places the part (a variable at the top, or a number in its statement), so that what is tied to it stays tied; do not wrap the statement in a new translate() or rotate(). If one number places several parts and the owner moved only one, say which others move with it and whether to untie it. If an edit conflicts with the notes file or would close something that must pass, say which and ask before you build. Do not change anything else.
```

For a copy: "make a second of part N (line L) and place it so its box is …". For a shape: "add a cylinder ⌀8 × 12 mm as a hole (cut from what it overlaps), its axis along Z, its box …; name its numbers at the top". For a description: "add here, at (402.1, 61.0, 34.5) on a face that looks toward +Z: 'a ledge to stop the balls' (the owner's words); design it to fit what is around it, measured with MakeModel". For a resize: "make part N 140.0 mm tall along its own up (from 130.0; for the board that is along its lean), keeping its bottom face where it is". For a rotation of a part with no hinge: "turn part N +15° about Z round its middle (x, y, z): its statement has no rotate yet".

### 6.5 The prompt and the tool's description

`PROJECT_WORK` (`engine/projects/profile.ts`) gets one static line: edits applied from the 3D view are the owner's exact word, with the shape and numbers given; make them and build without saying back first (the existing "When the owner gave the shape and the numbers themselves, build" made explicit), write each as the design's own numbers, never as a wrapper, ask only when an edit conflicts with the notes or would break what must keep working, and never undo an owner's edit to clear a print warning: say the warning and ask. A described piece is designed and built straight away too (the owner placed it and sees it at once; Undo is one button), and the answer says what was made.

MakeModel's description (`tool.ts`) gets one sentence: when the design has edits applied from the 3D view, the answer opens with whether each landed.

### 6.6 The check in MakeModel

When `makeModel` builds a `.scad` and its trace succeeds, it looks for an open Apply in that design's record (§6.8). With one, after `partsInfo`:

**Following a part across the build.** Statement line numbers move when CynCo adds lines, so a part is followed by its statement's text (comments and spaces ignored) and module, its place among the parts that statement makes, and the chain of calls it is made inside, in that order of preference; when the statement's text was changed (CynCo edited the statement itself), by its kind and triangle count and the nearest box. A part that cannot be followed is reported as such, never as landed.

**Target boxes.** Computed at Apply time (§6.3, step 5) from the part's triangles in the parts mesh, as checked there:
- move: the box shifted;
- rotate: the box of the part's triangles turned round its hinge, or its box centre when it has none (the box of a turned solid is not the turned box);
- resize: the part's own box with the dragged face moved; checked by turning the new part's triangles back into its own frame and comparing that box;
- copy: the original's box for the original (unchanged), and the moved box for a new part;
- shape, solid: the shape's box as placed and turned;
- shape, hole, and a moved hole: a hole's faces exist only where it cuts, so its faces must lie inside the target box (grown by the tolerance) and not be empty;
- description: a new part whose box lies within 10 mm of the clicked spot; its size is not checked.

**Landed** means every face of the part's new box is within **0.5 mm** of the target's (a rotation is checked through its box, so a degree of error at a 30 mm radius shows as about 0.5 mm). The answer gives the largest error.

**Came along**: every other part followed across the build whose box moved by more than 0.5 mm. **Gone**: a part from before that cannot be found and that no edit removed.

**New print problems** are read from the build report's numbers, never its sentences (a warning's sentence carries the size, so the 5 mm move alone would change the text of "it does not fit … 521 × 183 × 159 mm"). Against the numbers kept at Apply time (`report.json`'s `mesh`: `watertight`, `insideOut`, `shells` and `pieces`, `overhangArea`, `contactArea`, `fitsPlate`), a new problem is: a check that passed and now fails (watertight to open, outward to inside out, fits the plate to does not, some plate contact to none), more separate pieces than before, or overhang grown by more than a tenth and more than 1 cm². A worse number that was already failing is said as "worse": "overhang 129 → 141 cm²". Plate fit is left out for a **whole** (a design that another design under `models/` loads with `use` or `include`): a whole is the fit check, is never sliced, and is bigger than the plate on purpose (`PROJECT_WORK`, `profile.ts`).

**A whole's print files.** At Apply time the engine finds the designs under `models/` that load this one (`pathSpans`, `parts.ts`), and among them those that call a module some edited part is made inside (`within`): for the skee-ball machine, a move of the scoring board (inside `head_piece()`) names `print-head.scad`. The answer names them: "these print files hold a piece you changed: models/print-head.scad. Build each, so its print checks run". Each of those builds is an ordinary MakeModel with its own checks; the engine does not build them itself.

**When an Apply closes.** An Apply is checked by builds of its design in the turn it started and in the owner's next turn (CynCo may have asked a question first, and the owner answered); it closes at the end of the first of those turns in which a build checked it, or at the end of the owner's next turn without one, or when a new Apply or an Undo replaces it. A closed Apply is never checked again, so a build weeks later is not told about it. Its outcome stays in the record and on the view. How MakeModel knows: the project tool context (`setProjectToolContext`, `engine/projects/tools.ts`) carries the number of the owner's message the running turn answers (the Apply's own turn counts as one); the record keeps the Apply's number and the number of the turn whose build last checked it; a build checks the Apply when its turn's number is the Apply's, or the next one and no build of the Apply's turn checked it.

**The answer** opens with a section of at most 900 characters, taken from `ANSWER_BUDGET` before the rest (which already gives up detail by its length): one line per edit (landed with its largest error / missed with numbers / could not follow), the came-along and gone lines, the new print problems, the print files to build, and, when something missed, "fix it in the design and build again, unless the owner has said otherwise since". The record is updated with the outcome; a later build in the same turn checks again and the newer outcome stands.

### 6.7 Undo last apply

`POST /api/projects/:slug/models/undo-edits` with `{ model }` (one path segment, as the dashboard's `models` routes are), refused while a turn runs or a build of the project runs, as the Apply. It takes the newest Apply of that design's record not yet undone, reads the design as it was at its commit (a new `history.ts` function, `fileAtCommit(dir, commit, path)`, `git show <commit>:<path>`, the commit checked to be 40 hex digits and an ancestor of the project's HEAD), writes it with `writeBytesAtomic`, builds with `makeModel`, puts the design back when nothing could be built (as `switchPartApi` does), adds a dated line to the notes, commits, marks the Apply undone, and tells the chat's next turn through `noteChange`: "the owner undid the 3D-view edits <id>: models/<x>.scad is back as it was before them (Read it before you edit it, and do not redo them)". It answers with the new table, and every view of the model on the page reloads, as after Remove.

### 6.8 The record

`models/<output folder>/edits.json`, beside `parts.json`, written by the engine only, compactly and atomically after `folderFault`, git-ignored like the other built files (the output folder's `.gitignore` keeps only `report.json`, `build.ts`). It holds, per Apply, newest first, at most 20: `id` (8 hex), `at`, the chat, the owner-message number it was applied at and the one whose build last checked it, the design path and hash before, the commit of the undo point (or the reason there is none), the edits with their target boxes, the parts snapshot before (id, statement identity, box, own box, triangle count), the report's print numbers before, the print files that load the design and which modules each calls, the outcome (per edit, came along, gone, new print problems; null until a build checked it), whether it is open, and whether it was undone.

The six questions (AGENTS.md, "Smallest complete solution"):
- **Problem.** The check needs the "before" (boxes, the target boxes of turned parts, the old print numbers) after the build has overwritten `parts.json`, the parts mesh and `report.json`; the page needs the outcome after a reload; Undo needs its commit after a restart.
- **Why not what exists.** `parts.json` and `report.json` are rewritten by every build. Holding it in memory loses Undo and the outcome at the restart the phone engine does every merge. The chat transcript holds the turn's text but is not a store to read numbers back from.
- **State, dependencies, failure.** One JSON file per edited model, bounded (20 Applies; a model of 4,000 parts makes a snapshot of about 300 KB). A record that is missing, unreadable or not this schema reads as "no Apply" (nothing is checked, Undo is off, the page says why); a field that fails its check is dropped. The model can write the file: a forged record can at worst make the check report wrongly or Undo restore a commit of the project's own history, both owner-visible, never a write outside the project.
- **Verified by.** Unit tests of the reader against forged and broken files, as for `parts.json`.
- **Disabled or removed by.** Deleting the file: the next Apply starts a new one; nothing else reads it.
- **Maintained by.** `engine/print3d`, documented in its `CLAUDE.md`.

### 6.9 What the page is told

`GET …/models/parts` answers, beside what it answers today, each statement's hinge (point and axes, or null) and each part's own-box frame from `parts.json`, and `edits`: the newest Apply's id, when, its rows in words, its outcome (or null), the parts that came along by id, the new problems, whether it is open, and whether an Undo is available with its label. The page draws all of it as text.

## 7. Failure handling

| What happens | What the owner sees | What the engine does |
|---|---|---|
| Design changed after staging | The list says "made on an earlier version"; Apply refused with that reason | Nothing written |
| A turn is running | Apply refused: "CynCo is answering: Apply when it is done" | Nothing written |
| An edit names a part not in the table or a number out of bounds | The route's reason under the list, naming the edit | Nothing written |
| History commit fails | The Apply goes ahead; the Undo row says it is not available for this one, and why | `history.failed` journaled, record says why |
| CynCo ends the turn without building (it asked a question) | Rows read "not built yet" | Record stays open through the owner's next turn, then closes (§6.6) |
| The view's files do not match the design | Apply refused: "build it again" | Nothing written |
| The chat was switched before the turn started | Apply refused: "open this model's chat first" or "CynCo started answering" | The record entry removed |
| An edit missed | Row in red with the numbers; the answer told CynCo | Record holds the outcome |
| A part cannot be followed | Row reads "could not tell where it went" | Never reported as landed |
| The build fails | The chat shows MakeModel's failure as today; rows unchanged | Nothing checked |
| Undo cannot read its commit | The reason under the button; design untouched | Nothing written |
| Undo's build fails | "could not build the earlier design; it was put back as it was" | Design restored to what it was before the Undo |
| Engine restarts mid-turn | The turn ends as any turn does; the list stays "Applying" until the page asks the route, which answers the record (open, not built yet) and the list unlocks | Record on disk |
| Edit record unreadable | View works; no outcome; Undo off with the reason | Reads as no Apply |

## 8. How it is tested and verified

**Engine unit tests** (vitest, stand-in OpenSCAD as the package's tests use today, plus the real-output fixtures):
- The hinge and the own box: read from the tree for a statement with a rotate in its chain, inside a module call that is itself moved and turned, with none (box centre), and a tree line the reader does not know (box centre, with the reason); pinned against a tree the real OpenSCAD wrote, as `fixtures/` does for the trace.
- Target boxes: move, rotate about a hinge and about a centre (a solid whose turned box differs from its box turned), resize along a turned part's own axes, copy, each shape kind, hole containment.
- The Apply's cross-checks of the table and the parts mesh: a triangle count, a box or a part number that disagrees is refused, nothing written.
- New print problems from the report's numbers: a check that fails now, more pieces, overhang past the margin, a worse number already failing, and plate fit left out for a whole; the print files found for a whole by the modules they call.
- When an Apply closes: checked in its own turn, in the next only when its own turn did not build, never after; a new Apply and an Undo close it.
- Following parts: a statement moved down by inserted lines; a statement whose text was edited; a part gone; two parts from one module call; a part that cannot be told apart.
- The check's verdicts and the answer section: landed with error, missed with numbers, came along, gone, new warnings only, inside its 900 characters and the whole answer inside `ANSWER_BUDGET`.
- The route: each refusal of §6.3 with nothing written; the commit made; the record written; the turn started through the hook with the composed text; 20-edit cap.
- The record reader: missing, broken, another schema, forged fields, oversized.
- Undo: restores the exact bytes (hash equal), refuses while busy, refuses a commit that is not the project's, rebuild failure puts the design back, the chat is told.
- `headCommit` and `fileAtCommit` in `history.ts`, against a real git in a temp folder as `history.test.ts` does.
- The prompt line: `profile.test.ts` already pins the prompt; the new line is added to what it expects.

**Page tests** (lifted by text, as `engine/__tests__/dashboard/` does): the pure functions of the editor (the transform of a part's triangles, snapping, the staged list's model and its storage key, the rows' wording, the edit payload, the outcome's drawing as text, refusing a payload the route would refuse).

**Live check** (by hand, owner watching, after merge and restart): acceptance items 1 to 9 against the skee-ball project, in a browser on the desk and on the phone. `check.ts` gets `--edit <part> --move x,y,z`, which applies an edit to the record as the route does and then builds the design unchanged and changed by a given text substitution, printing the check's verdicts with the real OpenSCAD, so the check itself is proved against real output without the model.

`docs/POST-CHANGE-VERIFICATION.md` in full, reported as ran-and-passed, ran-and-failed or not run.

## 9. Documents to update

`engine/print3d/CLAUDE.md` (the edit routes, the record, the check in MakeModel, the gotchas), `engine/projects/CLAUDE.md` (the `applyEdits` hook in `ProjectsDeps`, the prompt line), `engine/bridge/CLAUDE.md` (the loop's new entry for an applied edit), `engine/dashboard/CLAUDE.md` (the routes in its 3D-view entry), the user guide's 3D section. No failure-log entry is closed by this; it is a capability.

## 10. Calls made in this design (for the owner to check)

Decided by the owner: stage then apply; a visible chat turn (approach 1); all three ways of adding; and, after the builder check, **a part turns about the design's own hinge** (its middle only when the design has none), so resizing follows the part's own axes (§6.2, "The hinge").

My calls, each correctable:
1. **Resize** is included (the owner said "etc."), along one of the part's own axes at a time, opposite face fixed.
2. An added shape can be a **hole** as well as a solid.
3. Parts tied to a moved part **come along**, and are shown after the build; CynCo asks before untying them.
4. **Snapping** 1 mm and 15°, Shift for 0.1 mm and 1°; a **copy** appears 10 mm along +X.
5. **Tolerance** 0.5 mm for "landed"; a described piece must lie within 10 mm of its spot.
6. **20 edits** per Apply; **20 Applies** kept per model for Undo; moves and sizes bounded at 1,000 mm, not by the plate.
7. **Apply is refused while CynCo is answering**, not queued (the design may change under the edits).
8. A **described piece is built straight away**, without a say-back first.
9. Undo goes back **one Apply per press**, and undoes anything changed since that Apply.
10. Staged edits are **kept in the browser** across reloads, per design version.
11. An Apply is **checked in its own turn and the owner's next one** only, then closes.
12. A **new print problem** is a check that newly fails or a number that got worse past a margin, read from the report's numbers; plate fit is not counted for a whole, whose **print files holding a changed piece are named for CynCo to build**.
13. The Apply **trusts the view's files after cross-checking them** against each other and the design, rather than tracing the design again inside the request.

## 11. Left to the builder

The gizmo's look and hit sizes; the panel's exact layout on the desk and on the phone; the highlight and outline colours; how the page's mesh copy is updated (one buffer rewrite per drag frame is fine at 4,000 parts); the turn text's exact wording within §6.4's content; the record's field names; how the new loop entry shares the click queue; splitting the page code into functions small enough to lift into tests.

## 12. What the build decided that this design left open

- The hinge does not turn when the part turns: it is the frame before the statement's rotate, which changing that rotate's angle leaves where it is. The part's own axes turn with it.
- One verdict per edited thing, not per edit: its edits compose into one target box, and that box is what a build can be held to.
- The editor is a box of its own under the parts panel, so the parts panel stays as it was.
- A described piece's spot is the middle of the clicked triangle.
- A turn is read off OpenSCAD's tree to 1e-4, because the tree carries six significant digits.
- The notes line of an Apply is written after its turn has started, so an Apply that never started leaves none.
- A design saved with CRLF line endings gets no undo point (the project's git converts them on this PC), and the view says why.
- Proved with the real OpenSCAD 2026.11.27 on a copy of the skee-ball whole (`bun engine/print3d/check.ts <copy> --edit 27 …`): `board_x` 488 → 493 for a 5 mm move landed within 0.0 mm; the design left as it was is a miss, "moved 0.0 of 5.0 mm along X"; `board_tilt` 12 → 15 for a 3° turn about the hinge's Y landed within 0.0 mm.
- After the final review (2026-12-10): a turn or a stretch is refused for a part of a table written before hinges were traced (rebuild first), and a turn for a part whose rotate cannot be read; every build of the owner's next turn checks an open Apply; a statement that makes a different number of parts after the build is paired by the nearest box; an edited part not followed is looked for where it was asked to go; the statement words in the turn text are held to the design; the record is kept under its reader's cap; a view nobody edits uploads nothing more; an engine error ends the "Applying" lock like a turn's end.

- In the owner's first use the same day (the skee-ball's new target, drawn flat in `board_solid()` and turned by the line that places that module), two things §6.2 did not foresee. The board's own statement has no rotate, so it had no hinge and would have turned about its middle, where `head_tilt` cannot put it: a part whose own chain has no rotate now turns at the first rotate of the chains around it in its module, or of the call that places that module, and never further out (a rotate there turns far more than the part: a whole machine turned). And its front half is sunk into the tray, so its faces' box changes shape as it turns: judged by its faces, a 25° turn the design made exactly read as 2.8 mm off. The trace now keeps each solid's own corners as the tree places them, the Apply turns them with the part, and a target so made (`exact`) is judged by the part's whole box: the same turn landed within 0.0 mm, and the design left as it was is a miss, 28.8 mm off (`check.ts --edit 27 --rotate 1,-25`, real OpenSCAD).
