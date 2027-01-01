## [0.8.0]

### Added

- An approval lasts through a merge conflict: once the agent has merged, the card lands by itself if the checks pass. Anything else that stops it asks again, and so does writing to its agent, changing its description or stopping it.

## [0.7.0]

### Added

- Close without landing: a card whose result is an answer (research, a prototype) is done without merging anything. Its work stays on its branch. People who may land find it on a card in review and in its menu; a card's agent uses `finish` with `keepBranch`, the orchestrator `close-card`.

### Fixed

- Abandoning a card whose pull request was open deleted its local branch.
- Lists in a card's thread fell apart.

## [0.6.2]

### Changed

- Several runs show as one line that sums them up. It opens to a compact list that scrolls, and stays as you left it.

## [0.6.1]

### Fixed

- In Radius and the Pi apps on a phone, the sidebar's button takes the place their title bar keeps for it, instead of being a second menu button in the middle.
- On a phone, the buttons and the state of an open card line up with the title bar above, and icons with the words they belong to.

## [0.6.0]

### Changed

- On a phone the whole board scrolls, with its column tabs always in sight; a swipe goes to the next column. A dot marks a column where a card needs someone, and the first of those shows first.
- Going back to the board finds the same column and place. A new card shows in its column.
- Changes wrap long lines on a phone, and by touch a tap on a line comments on it.
- By touch, Enter is a new line; the buttons add and send. Buttons have room for a finger.

### Fixed

- An open card and the orchestrator took only four fifths of a phone's width.

## [0.5.1]

### Fixed

- Opening a card's changes loaded the whole page anew.

## [0.5.0]

### Added

- A column for abandoned cards, on every board. Abandoning stops the agent and removes the worktree; unfinished work stays
  on its branch. Cards waiting for an abandoned one still wait. It can be taken up again.

## [0.4.2]

### Changed

- An open card or the orchestrator at full width leaves the sidebar where it is.

### Fixed

- At full width they left a fifth of the window to the board.

## [0.4.1]

### Added

- The sidebar, the file list beside changes and the card panel can be dragged wider or narrower. Double-click the line to
  reset it.

## [0.4.0]

### Added

- A page with everything a card changed: side by side or in one column, by file, with comments on lines that go to the
  agent together. Cards show how much they changed. Landed cards show what landed.
- The orchestrator can comment on lines (`note`).

### Fixed

- A running card without a progress line showed its description's Markdown marks.

## [0.3.0]

### Added

- An orchestrator per board: one long session to talk to beside the board, with instructions people write.
- Runs: batches of cards worked through towards a goal, with their progress above the columns.

### Fixed

- The settings page took every click for the folder picker's.

## [0.2.0]

### Added

- A limit on how many agents of a board work at once (three unless changed), and a queue that starts the next by itself.
- The sidebar shows what each board's agents are doing.

### Changed

- The list of every session in Pi became a page of its own with the sessions of no card.

### Fixed

- Descriptions and comments use the app's typeface.
- A card's title no longer disappears when its panel is taller than the window.

## [0.1.0]

### Added

- Boards of cards for a project, with columns that belong to four fixed stages, dependencies, labels and an archive.
- A session and git worktree per started card, landing (squash, merge or rebase; local, push or pull request) with checks,
  and cleaning up. Jobs go on after a restart.
- Comments and files on cards. Pictures reach agents inside the message.
- Agent tools to plan, start and report cards, and review requests in Pi's Inbox.
- Adding a board asks for the project, or makes a new one, and the Inbox opens in the app.
- The app: To do over all boards, the board, the open card beside its session, the overview, and a tile on Home.
