# Kanbanestrator guide

Run a project from its Kanban board, people and agents together. Every started card gets an agent of its own in a git
worktree of its own. Landing the card merges the work and removes the worktree.

[DESIGN.md](DESIGN.md) says why it works the way it does.

## Use

1. Open **Kanbanestrator** (Home's tile, or Switch app).
2. Press **Add a board** and pick a project, or **New project…** to make one for a folder with a git repository. The board
   works on the project's folder.
3. Write what should be done and press Enter. The first line is the title. Paste screenshots into the same field.
   ⌘ Enter starts the card right away.
4. **To do** collects what needs you: questions, reviews, stuck cards and your own cards. **Land** merges a card into the
   base branch. **Request changes** sends it back to its agent.

**Orchestrator**, at the top right of a board, is one agent for the whole board, in one session that goes on. Tell it what
you want ("work through the backlog and tell me what came of it"), or write into the new-card field and press **Ask the
orchestrator**. It makes cards and works through them in **runs**: the board starts the cards, a few at once, and tells it
when one is offered, asks, gets stuck or is done. It may send work back (three times, then a person looks), answer agents'
questions, and land cards where the board lets agents land. What it goes by is yours to write: the pencil opens its
instructions, like an AGENTS.md that agents can't change.

**Changes**: the numbers on a card (3 files +8 −6) open everything it changed on one page, uncommitted work too. Press **+**
beside a line, or drag over several, to comment. Comments wait until you press **Request changes** (or answer the card in
any other way) and go to the agent together. **Viewed** folds a file until it changes again. After landing, the same page
shows what landed. While an agent works, the page says when there is more to show. Files over 300 kB and binary ones are
listed, not shown.

**Inbox** has every request in Pi that waits for you, of cards or not, and answers them in place.

The sidebar shows under each board what its agents are doing right now. **Other sessions** are those of no card.

Drag the line beside the sidebar, the file list or an open card to resize it; double-click it to reset.

`c` jumps to the new-card field, the arrow keys move between cards, Enter opens one, Escape closes it.

On a phone a board shows one column at a time: tap its tab or swipe. A dot on a tab says that a card there needs
someone. Cards move by their menu, and in the changes a tap on a line comments on it.

## How cards move

| Stage | What it means |
| --- | --- |
| Backlog | Nothing exists yet but the card |
| Working | It has a branch, a worktree and a session; a person's own card has none of them |
| Review | The agent offers its work |
| Done | Landed, or closed without landing. The worktree is gone, the session moved to the project folder |

**An approval lasts through a merge conflict.** If a card you told to land conflicts with the base, its agent merges, and the
card then lands by itself once the board's checks pass. It asks you again if anything else stops it: a check fails, or the
agent didn't solve the conflict. So it does if you write to its agent, change the card's description or stop it meanwhile.

**Close without landing** is for cards whose result is an answer and not a change: research, a prototype. Pick it on a card
in review or in its menu. The card is done, nothing is merged, and cards that wait for it can start. Its work stays on its
branch, which the card names, and its changes can still be read. Archive the card to throw the branch away. Its own agent
can do the same with `finish` and `keepBranch`, the orchestrator with `close-card`.

**Abandoned**, the last column, is for cards you give up. Drop one there or pick **Abandon** in its menu: its agent stops, the
worktree goes, and unfinished work stays on the card's branch. A card that waits for it still waits. **Take it up again** puts
it back into the backlog, and starting it goes on from that branch.

At most three agents of a board work at once; change the number above Working. Starting more puts cards in the **queue**,
and the board starts them in the order of their column. **Queue all** does it for a whole column. A card that waits for you
or for other cards gives its place to the next, so for a moment after your answer one more than the limit may work.

Columns belong to a stage. Add more in the board's settings; what happens to a card depends on the stage alone.

An agent that stops without offering its card or asking anything is reminded once. After that the card is **Stalled** and
shows in To do.

## Settings of a board

The branch to land in, as one commit, a merge or a rebase; locally, pushed to `origin`, or as a GitHub pull request
(needs `gh`, signed in). Commands to set up a worktree and to check the merged result. Whether agents may land on their own.
Where worktrees go: `.worktrees` in the project by default, kept out of `git status`.

With worktrees inside the project, agents get the project's AGENTS.md and the worktree's. They are told the worktree's
counts. A folder outside the project (`../name`) avoids it.

## For agents

`mitsuhiko__kanbanestrator__board`, for every session at or below a place with a board:

- `make`, `cards`, `card`, `create`, `edit`, `start`, `comment`, `attach`, `attachment`
- in the board's orchestrator: `run`, `send-back`, `note` (a comment on lines), `answer`, `close-card`, and `land-card` where the board allows it
- on the card a session belongs to: `progress`, `ready`, `block`, `finish`, and `land` where the board allows it

## Who may do what

| Role | May |
| --- | --- |
| Viewer | read cards, threads and files |
| Participant | make and change cards, comment, start, request changes |
| Editor | land, close without landing, abandon, archive, change settings |

Agents can't change settings, archive cards or discard work.

## What it never does

- Merge in the project folder: conflicts and checks happen in the card's worktree.
- Overwrite your uncommitted changes: git refuses the landing if they overlap, and the card says which files.
- Remove work that didn't land without a person's yes. Ignored files that look like yours (`.env`, databases) are named
  before they go, unless they equal the project's.

## Limits

- Files are in Pi's data folder. Pi's backup doesn't include them.
- A worktree is no sandbox: agents can reach the rest of the machine as in any session.
- Descriptions are edited by one person at a time; the last save wins.

## Develop

Needs a Pi Roam checkout at `../pi`.

```sh
npm install --ignore-scripts && ./scripts/link-dev.sh
npm run format
npm run viewer   # after a change in the diff viewer's source or a new @pierre/diffs
npm run check
npm test
```

The tests use real git repositories, a real Pi with scripted agents, and Chrome. The app's screenshots land in
`/tmp/pi-roam-shots`.

| Folder | Holds |
| --- | --- |
| top | what Roam loads (`server.ts`, `worker.ts`, `web.tsx`) and what every part shares by contract |
| `shared/` | rules without side effects: card states, prompts, comments on lines |
| `server/` | the store, the board's methods, the engine, git |
| `worker/` | the agents' tools, and how words reach a session |
| `web/` | the page: `app/` (sidebar and screens), `board/`, `card/`, `changes/`, `parts/` |
| `viewer/` | the diff viewer's source, and its build in `dist/` |
| `test/` | tests of all of it |
