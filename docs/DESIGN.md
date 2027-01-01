# Kanban orchestrator for Pi Roam: design

Status: version 0.1.0 is built. The box below says where it differs from this design; [GUIDE.md](GUIDE.md) says how to use it.

> **Built differently**
>
> - Files travel in pieces over the board's own methods, not over an HTTP route. Access is then the board's, with nothing
>   to sign.
> - A card may only wait for cards of its own board.
> - Card descriptions are ordinary text, saved whole, not edited live by several people.
> - Cards that need you are highlighted, not moved to the top of their column, which would undo the order people chose.
> - Columns can already be renamed, added and removed in the settings.
> - Ends of runs are read from the sessions' states on the server, which covers answered, failed and stopped runs alike.
>
> - Agents at once are limited per board (0.2.0), against section 9: 29 cards showed why. The server keeps count, never an
>   agent.
>
> **Not built yet**
>
> - Seeing who else looks at a card or types, marking up screenshots, small previews of pictures, exporting a board.
> - Stopping terminals that still run in a worktree before it is removed.
> - Pull requests are written but were never run against GitHub.

Constraint: **Roam is not changed.** Everything here uses what plugins can do today. Section 15 lists each limit we hit and
how we live with it.

Claims about Roam marked **(checked)** were read in its docs or source, or tried with git 2.50, on the day this was
written. Items marked **(to prove)** need a spike before we rely on them.

## 1. What we are building

An app where you run a project by looking at its board, not at a list of chats. People and agents work the same cards:
they create, discuss, start, review and land them. Each started card gets its own agent session in its own git worktree,
and landing the card integrates the work and removes the worktree.

The scarce resource is a person's attention. The app has to answer, in this order:

1. What needs me now?
2. What is happening in each project?
3. What did this one agent do? (rarely, so sessions are folded away)

Not in the first version: jj, editing the columns, stacked branches, concurrency limits, estimates and sprints.

## 2. Principles

1. **The card is the durable object.** The session, branch and worktree are resources a card holds for a while.
2. **Store facts, derive the rest.** "Blocked", "agent running" and "needs you" are computed. If they were stored as
   columns they would drift from the truth.
3. **The server does mechanical work, agents do judgment.** The server runs git with fixed steps. Conflicts and failing
   checks go back to the card's agent.
4. **Never destroy unintegrated work without a person's explicit yes.**
5. **No silent stops.** Every card in progress is either being worked on, or shows up in someone's To do.

## 3. The card

### Stages and statuses (stored)

Like an issue tracker, we separate two things:

- A **stage** is one of four fixed kinds. All automation depends on it: worktrees, landing, To do, dependencies.
- A **status** is a column on the board. It has a name, a colour, an order, and belongs to one stage.

A new board has one status per stage, with the stage's name. Later, people can add statuses such as "Triage" and "Next"
(Backlog), or "QA" (Review), without touching the automation. Statuses are rows in our tables from the first version. Only
the screen for editing them comes later. Every stage always keeps at least one status, and one is its default.

Moving a card within a stage only changes its column. Moving it to another stage runs that stage's action. Agents name
stages through their tools (`ready`, `finish`), so renaming a column cannot break them.

Priority, estimates and own fields can be added the same way later: as data on the card that no automation reads.

| Stage | Meaning | Session and worktree |
|---|---|---|
| Backlog | not started | none |
| Working | someone is on it | created on the way in |
| Review | the work is offered for landing | kept |
| Done | landed, or finished without code | worktree and branch removed, session kept |

This replaces the "Needs input" and "Landing" columns I suggested earlier. An agent can need an answer while Working or
in Review, so that is a badge and not a stage. Landing is an operation on a card in Review that takes seconds, or days
for a pull request, so it is also a badge.

Archived is separate from the stage. Cancelling a card means archiving it before it is Done.

### Conditions (derived, shown as badges)

- **Blocked**: a card it depends on is not Done.
- **Running / idle / failed**: from its session.
- **Needs you**: an open request on it is addressed to you.
- **Stalled**: it is Working and its agent stopped without saying why. See section 7.
- **Landing**: queued, running, or waiting on a pull request.

### Fields

- title, description (shared live text), labels, status, order within the status
- `responsible`: the person who gets the card's To do items. Default: whoever created it. For a card an agent creates:
  the responsible person of that agent's own card, or else the person who made that agent's session. If that person is
  gone, everyone who may land on the board gets the items.
- `worker`: agent or a person. A person's card has no session, and gets a worktree only if they ask for one.
- `blockedBy`: cards, in any board the author can read. Cycles are refused.
- `createdFrom`: the card whose agent created this one. For context only, it blocks nothing.
- `startWhenUnblocked`
- `session`, `branch`, `worktree`, `baseCommit`, `landing`
- a history of who did what

One card maps to one session. Review feedback goes to that same session, which still has the context.

## 4. Where things live

- **One board per workspace, as a thing of our own kind.** Things come down to the workspaces below them **(checked)**,
  so sessions in the project hold the board without extra setup. A second board in one workspace is refused. If one
  project ever needs two, labels and filters come first.
- **Cards live in our own Durable tables**, one row per card, and not as one value per board. We need queries across
  boards (To do, overview, dependencies), and one edit should not rewrite a whole board.
- **Card sessions are ordinary sessions in the board's workspace.** They also show in the Coding app, which is the
  escape hatch if our app is broken or uninstalled.
- **A board's repository is optional**: a machine and a folder, taken from the workspace's session defaults at first.
  Without one, cards still get sessions, no worktree is made, and Land becomes "Mark done".

## 5. Starting a card

Starting takes several steps that can each fail, and the server can stop between any two. So a start is a small stored
job, and every step first looks at what already exists:

1. Claim the card: Backlog to Working, in one transaction. A second start gets the first one's result.
2. Record the names first: branch `card/<short-id>-<slug>`, folder `.worktrees/<short-id>-<slug>`.
3. Resolve the base and run `git worktree add`.
4. Run the board's setup commands, for example `npm install`.
5. Make the session with the worktree as its location.
6. Send the assignment, with a fixed request id so that a retry is not delivered twice.

If a step fails, the card stays in Working with the error and a Retry. It does not jump back to Backlog, because
something may already exist on disk.

The short id keeps two cards with one title apart. Names never change after the start, even if the card is renamed.

The assignment holds the title, description, comments so far, what the blocking cards landed, and how to finish. Later
changes to the description are sent to the agent as an input, since it has already read the old one.

## 6. Worktrees

Default: `<project>/.worktrees/<name>`. A board can set another folder, relative or absolute. A card can opt to work in
the project folder itself; only one such card runs at a time.

We add `.worktrees/` to `.git/info/exclude`, which leaves the project's files alone. Plain git needs no more.

Nesting worktrees in the project has costs:

- **AGENTS.md arrives twice.** Roam reads AGENTS.md from `/` down to the working folder **(checked)**. In a nested
  worktree that means the project's copy and then the worktree's copy, and they may differ. A plugin cannot remove one of
  them. Each is labelled with its path and the nearest comes last, so we add one rule to the assignment: the worktree's
  copy counts, ignore the project's. The remaining cost is the extra text in each request.
- **Module lookup escapes upward.** Node falls back to the project's `node_modules` when the worktree has none. That can
  look convenient, and it hides a missing install or a wrong version.
- **Tools that ignore `info/exclude`** may scan every worktree: test globs, type checkers, file watchers.

A sibling folder such as `../<project>.worktrees/` avoids all three. `.worktrees` stays the default as you decided. The
board's setting explains the difference, so a project with a very long AGENTS.md or a greedy test runner can switch.

**Cleanup** always goes through `git worktree remove` without `--force`. If git refuses because of modified or untracked
files, the card shows them and a person chooses: keep, commit, or discard.

Git deletes **ignored** files without asking **(checked)**. That is right for `node_modules`, and wrong for a local database
or an edited `.env`. If ignored files other than well-known build output exist, the card lists them before cleanup.

## 7. Working together

### Comments

Each card has one thread that people and agents share. A comment is stored on the card first, then delivered:

- A person's comment on a card with a session goes to its agent as an input, and reaches a working agent
  at its next step. The composer says so: "Sends to the agent".
  A toggle makes it a note for people only.
- An agent's comment is not sent to its own session. `@` mentions of other cards' agents are left out at first, because
  agents answering each other's comments could loop.
- Before the card is started, comments wait and become part of the assignment.

Comments are for what matters to the card: decisions, findings, review. The transcript holds the rest.

### Attachments

Cards, comments and review feedback take any file: screenshots, recordings, logs, PDFs, patches. Pasting a screenshot
must work everywhere text can be typed, including the field that creates a card.

**People** paste, drop or pick files, or take a photo on a phone. An upload shows at once with its progress and can fail
and retry without losing the text being written. Images show inline in descriptions and comments and open in a viewer.
Recordings play in place. Other files are a chip with name and size.

**Agents** attach files from their worktree with `attach`. This matters most at review: `ready` takes screenshots, so for
a visual change you judge the pictures on the card and not a description of them. A before and after pair shows side by
side.

**Marking up a screenshot** (arrows, boxes, text, crop) is how people say "this is wrong here". The original is kept, and
the marked-up copy is a new attachment. This comes after basic attachments, but the data model allows for it from the
start.

**Storage**

- Files belong to the board and live in a folder of ours in Pi's data folder on the server. Their details, with size and
  a checksum, are in our tables. They cannot live
  in the worktree, which is deleted, or in a session's uploads folder, which only exists after the start and sits on the
  session's machine.
- The bytes go over an HTTP route that checks access to the card. Roam's page link carries at most 1 MiB per message, and
  routes are its way to move files **(checked)**.
- Images get a small preview, so a board with many screenshots stays fast.
- Only known image, video and audio types show inline. HTML and SVG are only ever downloaded, since they could run code
  in Pi's page.
- Proposed limit: 100 MB per file.
- Files are kept while the card exists, also when it is archived, and are deleted with it. A file uploaded for a text
  that was never sent is removed after a day.

**Reaching the agent**

- **Pictures are in the message itself.** What the server sends a session is text only **(checked)**. But our plugin also
  has a part that runs in the session's own worker, and from there an input may carry images, which Roam scales for the
  model **(checked in the types, to prove)**. So the assignment, comments and change requests go from our server to our
  worker part, which places text and pictures together. The agent cannot overlook a screenshot.
- If a message has more than a few pictures, the first ones are included and the rest are named. The agent opens those
  with the `attachment` tool, which returns the picture.
- Other files are copied to the session's machine on request, outside the worktree, so they cannot be committed by
  accident.

**Backup:** Roam's backup sends its stores and no loose files **(checked)**. It cannot be turned on yet in today's Roam
**(checked)**, so nothing is lost now. Once it can, a restored board will have its cards but not its files. A missing file
then shows as a named placeholder. The board also gets an **Export**: cards, comments and files in one archive. That is
the honest state without changing Roam.

### Requests

Anything that needs an answer from an agent's side is a Roam request, so it is in the Inbox too:

- **Question**: Roam's own type, asked with Roam's own tool. Its answer reaches the agent as a new turn **(checked)**.
- **Review**: our type, raised by `ready`. Answers: **Land**, or **Request changes** with text and pictures. "Discuss" is
  a comment and leaves the request open.

Review is declared so that its answer does not wake the agent by itself, which Roam allows **(checked)**. Otherwise "Land"
would start a new turn in the very folder we are about to remove. Our server follows the outcome instead: Land starts the
landing, and Request changes moves the card to Working and sends the text and pictures.

**One answer, wherever it is given.** The Land button on the board and Land in the Inbox do the same thing. If someone
answers in one place, or drags the card elsewhere, the request is withdrawn or answered in the other. This works because
the agent's session raised it: Roam lets the asking session withdraw its request, while a request raised by our server
could not be withdrawn for it **(checked)**.

A card that a person moves to Review by hand has no request. It shows in To do and not in the Inbox.

Archiving a session closes its open requests **(checked)**, so we never archive one while its card still waits for an
answer.

### Stalled cards

Agents will end a turn without calling a tool: they finish and only say so, hit an error, or ask in plain text. Our worker
part gets a call when a run has answered **(checked)** and tells the server whether requests are open. Runs that failed or
were stopped show in the session's state, which the server follows.

- **Answered**, card still Working, nothing open and not blocked: one reminder to use `ready`, `ask` or `block`. If the next
  run ends the same way, the card is Stalled and goes to To do. One reminder only, so this cannot loop.
- **Failed**: straight to To do with the reason.
- **Stopped by a person**: no reminder, since they meant it. The card says "Stopped by ...".
- **Subagents still working**: not stalled.

I consider this essential. Without it, cards look busy while nothing happens, and you are back to checking sessions.

### Who may do what

| Role | May |
|---|---|
| Viewer | read the board and comments |
| Participant | create and edit cards, comment, move, start, answer |
| Editor | land, archive, change board settings |

A comment that reaches an agent also needs Send on that session. If a card's session is private, others see the card and
only that it has a session.

## 8. The app

The experience is a requirement here, on the same level as landing correctly. If the board is slower or less clear than
opening a chat, nobody will use it.

### Sidebar

1. **To do**, across all boards you can see, most urgent first:
   - requests addressed to you (questions, reviews)
   - your failed or stalled cards, and failed landings
   - cards assigned to you as the worker
2. **Projects**: each opens its board, with a small count of running cards and cards that need you.
3. **Sessions**, folded, with a filter. Sessions without a card show here too.

To do is computed, never typed in, and an item leaves when its cause is gone. A personal todo is a card with you as its
worker. This is my answer to the question we left open: one list, and no second kind of todo.

### The five things that must feel great

**1. Getting a thought onto the board.** One key opens a single field from anywhere in the app. Type or paste, including
a screenshot, and press Enter: the card is in Backlog. Another key creates and starts it. The first line is the title and
the rest the description. Nothing else is asked, and the project is the one you are looking at.

**2. Reading the board at a glance.** A card shows its title, one line on what is happening, and at most one highlighted
state. If several apply, the most urgent wins: failed, needs you, stalled, landing, blocked, running. Everything else is
quiet. A screenshot shows as a small preview. Cards needing you come first in their column. Running cards show the
agent's latest progress line, not a spinner alone.

**3. Working through To do.** Selecting an item opens everything needed to answer it: the question, the agent's summary,
its screenshots, and the changes. You answer there, and the next item opens. Clearing ten reviews should never mean
opening ten chats.

**4. Reviewing.** The summary, screenshots and earlier check results come first, the diff one click away. There are three
actions: Land, Request changes, Discuss. Request changes takes text, pasted pictures and the comments made on the diff, and sends
them to the agent as one message.

**5. Going from card to agent.** A card opens beside the board, so you keep your place. It has the description and thread
on one side and the live session on the other, and can fill the window. Back returns to the same scroll position. Every
card has an address you can share.

### How it behaves

- **Instant.** Moves, edits and comments show at once and are taken back with a reason if refused. Target: visible
  feedback within 100 ms, and a board of 200 cards that scrolls and drags smoothly.
- **Calm.** Cards do not jump while you point at, drag or type in them. If others change the order, new positions apply
  once you are done. No toasts for normal agent activity.
- **Undo before confirm.** Moving, archiving and editing can be undone. We ask first only when work would be lost.
- **Dragging is never the only way.** Every action works from the keyboard and from the card's menu. Dragging to Working
  starts the card. Dragging to Done lands it, and shows what will
  happen before the drop.
- **Every state has a next step.** Starting shows its current step (making the worktree, installing, starting the agent).
  Every failure says what happened in plain words and has a button that helps.
- **Others are visible.** You see who is looking at a card and who is typing, people and agents alike.
- **Drafts survive** a reload, a lost connection and closing the card, attachments included.
- **An empty board** explains itself with one field: "What should be done?"

### Desktop and phone

They are designed separately. On a desktop: the columns side by side, the card beside them, keyboard throughout. On a phone, To do is
the start screen and the board shows one column at a time. Phone work is answering, reviewing, commenting and adding a
card with a photo, all with one hand. Moving is a menu there, not a drag.

### Look

Roam's own components and design tokens, so it fits light and dark themes and the rest of Pi. The session is Roam's
`SessionFrame`, which other apps may place **(checked)**, and the Changes pane comes with it. The overview at Global shows
all boards, one row per project. The Home tile opens it, through `homePart` with slot `tile`, which takes a title, an icon
and an address **(checked)**. It shows no count, since Home offers
no place for one. The count is in our sidebar.

### How we make sure it is good

1. **Prototype first.** A clickable version with made-up data, before any server code, for five flows: capture with a
   screenshot, glance, clear To do, review and land, and recover a failure. On desktop and phone.
2. **You use it and we change it** until it feels right. Only then are the data model and tools fixed. If a flow needs
   something the model lacks, the model changes.
3. **Test with ugly data**: 200 cards, very long titles, ten running agents, a slow connection, three people on one board.
4. **Use it on itself** as soon as local landing works, and fix annoyances before adding features.

## 9. Agent tools

An agent gets the tools because its session holds a board, not because of which app a person has open. Agents keep
working when nobody is looking.

**Any session that holds a board**

- `cards`, `card`: list and read
- `create`: one or more cards with dependencies between them, all or nothing. Each needs
  `start: "now" | "when-unblocked" | "backlog"`, with no default, so the choice is explicit.
- `edit`, `comment`, `start`
- `attach`: add files to a card or comment, and `attachment`: open one

**Only the session assigned to the card** (checked on the server against the caller, not only hidden)

- `progress`: one short line, shown on the card.
- `ready`: move to Review with a summary, how it was tested, and screenshots if anything visible changed. Refused while
  the worktree has uncommitted changes. This is also how an agent asks to land.
- `block`: add a dependency and stop until it lands. The server wakes the session when it does.
- `land`: land without a review. Offered only on boards that allow it. Elsewhere the agent uses `ready`, also when a
  person in the chat says "land it", and the answer is one click.
- `finish`: Done without code, for research and similar. Refused while there are unlanded commits.

Asking a person uses Roam's own ask tool. We only link the request to the card.

There is no limit on started cards, as you decided. We should still record which agent created what, and offer **Pause
board**: nothing new starts and running agents are stopped. It is a stop button for a runaway, not a quota.

## 10. Landing

### Settings, per board, with an override per card

| Setting | Choices | Default |
|---|---|---|
| Base | a branch | the repository's default branch |
| Shape | squash, merge commit, rebase | squash |
| Publish | local, push, pull request | local |
| Checks | commands to run | none |
| Agents may land | after a person's approval, on their own | after approval |
| After landing | keep the session, archive it | keep |

Squash is the default because agents make many small commits and one card is one reviewable change.

### Steps

One landing at a time per repository. The queue belongs to the repository and not the board, since two boards may share
one.

1. **Preconditions.** The worktree is clean and the card's branch is checked out.
2. **Update.** Fetch if publishing remotely. Bring the base into the card's worktree: a rebase for the rebase shape, a
   merge for the others. On a conflict, abort, move the card to Working and tell the agent. A person's approval holds
   through it: when the agent offers the card again, it lands without a review, unless it is the same conflict again.
3. **Check** the result in the worktree. On a failure, do the same with the output.
4. **Build the commit.** For squash and merge commits this uses exactly the tree that was checked, so what lands is what
   was tested.
5. **Look again.** The branch must still be the one we checked, with a clean worktree. Agents and people can write while
   checks run. If it changed, start over at step 1.
6. **Publish.** The base may only move forward from the commit used in step 2. If it moved meanwhile, go back to step 2,
   at most three times.
7. **Confirm** that the base contains the landed commit, and record its hash on the card.
8. **Clean up** (section 11).

Merging happens in the card's worktree, never in the project folder. A stop button works until step 6.

### Publish modes

- **Local.** If the base is checked out in the project folder, run `git merge --ff-only` there. Git allows unrelated local
  edits and refuses if they overlap **(checked)**, so your open edits do not block landing in general. On a refusal, the
  card goes to To do and names the files. If the base is checked out nowhere, move the branch directly, expecting the old commit.
- **Push.** Push first. The remote decides whether we were up to date. Then update the local base if that works; if not,
  the card is still landed and shows a note.
- **Pull request.** Push the branch and open a PR with `gh`. The card stays in Review with a PR badge and leaves the queue.
  The server checks the PR from time to time. Merged leads to cleanup, closed leads to To do.

A custom script mode can come later. It needs a clear contract for how the script proves that it landed.

### Settings stay in Durable

I am dropping the idea of an extra settings file in the repository for now. An agent can edit files in its worktree, so
it could change the checks that judge its own work. If we add a file later, it must be read from the base branch.

## 11. Cleanup

After a confirmed landing:

1. **Wait for the session's run to end.** If the agent called `land`, it is still running inside the folder we are about
   to delete. `land` therefore answers "queued", and the work starts after the run.
2. **Stop what still runs there**, such as terminals and dev servers.
3. **Move the session to the project folder.** The server may do this for any session **(checked)**. Subagents with a folder
   of their own in the worktree move too. Sending the
   agent a message would start a turn, so our plugin's own section in its prompt changes instead: the card landed, and
   you now work in the project folder.
4. **Remove the worktree, then the branch.** Git refuses the other order **(checked)**. After a squash, git does not see
   the branch as merged and `git branch -d` may refuse. We then delete it only if it still
   points at the commit we checked.
5. **Archive the session** if the setting says so.

A failed cleanup never makes a landed card look unlanded. It is Done with a "cleanup failed" badge and a Retry.

**Follow-ups after landing.** The session stays usable, now in the project folder. A worry remains: "one more small fix" would
be made directly in your main checkout. So the prompt section says to answer questions there and to use `create` for changes, and the
card offers **Continue as new card**, which starts fresh in a worktree with this card linked. This is guidance and not a
lock.

**Archiving an unlanded card** stops the agent, then removes worktree and branch. If there are unlanded commits or changes,
a person must choose between keeping the branch and discarding it. Agents cannot discard. We record the branch's last
commit, so a mistake can be undone until git prunes it.

**Archiving a session by hand** in the Coding app does not archive the card. The card shows "session archived" and offers
Restore.

**Removing a board** is refused while it has worktrees.

## 12. Dependencies

- A dependency is met when its card is **Done**. For code this means it is in the base, so dependents start from an up to
  date base and need no stacked branches.
- With "push" or "pull request", new worktrees start from the fetched remote base.
- Archiving a blocker that never landed does not unblock its dependents. They go to To do: "blocked by a cancelled card".
- `when-unblocked` starts a card once its last blocker is Done.
- The cost: a chain of cards is only as fast as its reviews. If that hurts, stacking is the next thing to design.

## 13. Trust

- **Attachments are visible to everyone who can read the board.** Screenshots often show private data, so the upload says
  who can see it when the board is shared.
- **Agents act on text from others.** A card's text or a picture on it becomes another agent's instructions. We always show
  who wrote it, and text from an agent is marked as such in the assignment.
- **Starting a card runs an agent on a machine.** A start by an agent uses the board's settings only: its machine, folder
  and model. An agent cannot pick others.
- **Setup and check commands run with the machine user's rights.** Only an Editor may change them, and never an agent.
- **Worktrees are not a sandbox.** An agent can still reach the project folder and the other worktrees.

## 14. Recovery

The board, git and the sessions are three stores without a shared transaction, so they will disagree at some point. At
server start, and before each operation, we compare a card with what exists:

| Found | Do |
|---|---|
| start or landing job unfinished | continue at the first step whose result is missing |
| base already contains the recorded landing commit | mark it landed and go on to cleanup |
| worktree gone, branch there | offer to recreate it |
| branch gone too | To do, and do nothing automatically |
| folder in `.worktrees` that no card knows | list it in the board's settings, never delete it |
| machine offline | show it and wait |

## 15. Living with today's Roam

| Limit | What we do | What remains |
|---|---|---|
| AGENTS.md is read from every parent folder | a rule in the assignment, sibling folder as an option | extra text per request |
| Server messages to a session are text only | our part in the session's worker places text and pictures | needs a spike |
| Backup leaves out loose files | placeholders, and an Export per board | files are not in Pi's backup |
| Only the asker can withdraw a request | the card's session raises reviews | none |
| An answered request wakes the agent | our Review type turns that off | none |
| Home tiles have no count | count in our sidebar | none |

If the picture spike fails, we fall back to naming the pictures in the text, with the `attachment` tool to open them.

## 16. Order of work

1. **Clickable prototype** of the five flows (section 8), on desktop and phone, with made-up data.
2. **Spikes** for what could change the design, at the same time:
   - place an input with pictures from our worker part
   - run a worktree's whole life from the server: make it, move a session in and out, remove it
   - report the end of a run, for answered, failed and stopped runs
   - raise a Review, answer it from the board and from the Inbox, withdraw it
   - upload and show a 100 MB file through our route
3. **Board without git**: cards, comments, attachments, live updates, tools, sessions, stalled detection, and the app
   with its sidebar and To do. Columns are stored as statuses from here on.
4. **Worktrees and local landing**, with cleanup and recovery. From here we can build the project with itself.
5. **Push and pull request**, automatic starts, overview, Home tile.
6. **Later**: own columns, marking up screenshots, priority and own fields.

The git part gets tests against real repositories, including stopping the server after every step of a start and a
landing.

Practical note: Roam's plugin scaffold refuses an existing folder, and this file already sits in it. We scaffold elsewhere
and move the files in.

## 17. Decisions

**Made**

- Four stages, with columns as statuses that people can add to later.
- Landing squashes into the local base branch, after a person's approval. Both can be changed per board.
- `.worktrees` in the project is the default, with another folder as a setting.
- After landing, the session moves to the project folder and stays usable. Archiving it is a setting.
- No changes to Roam.

**Open** (we go with the proposal unless you object)

1. **Name.** `mitsuhiko.kanban` is taken by the demo, and a plugin's name is part of its stored data, so changing it later
   means losing or migrating boards. Proposal: `mitsuhiko.kanbanestrator`, shown as "Kanbanestrator".
2. **To do is only computed.** A personal todo is a card with you as its worker.
3. **Attachments** up to 100 MB each, kept as long as the card exists, archived or not.
