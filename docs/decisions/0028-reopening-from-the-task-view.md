# 0028: Reopening a done task from the task view

Status: asked for by the owner 2026-12-18 ("unticking from the web is a good
option to have"), built the same day, live on hosted via #376. Amends
[0023](0023-ticking-from-the-task-view.md), which left reopening out because
the view showed no done task to untick.

## What changed

The view hides done tasks everywhere, which is right for daily use. To check
that nothing open was ticked by mistake, Projekte now lists each page's done
tasks in a closed "Erledigt (N)" part under its open ones. A done
task found there that is still open has to be reopenable from the same place.

## Decision

- **A tap on a done task's ticked box reopens it in OneNote**, for a user who
  holds `onenote-edit`. The tap is the yes, as with a tick. Grouped exactly as
  ticks are (0027): "vorgemerkt" at once, sent with any waiting ticks about two
  seconds after the last tap, one page at a time. (First built one per tap;
  changed 2026-12-18 after the owner found it behaved like ticks before 0027.)
- **The same writes as a tick, with `done` turned the other way.** A row goes
  through `update_row` with `done: false`; a line through the replace, its tag
  turned from `to-do:completed` back to `to-do`. No new operation, capability
  or migration; the operation table and `test/operation-boundary` are
  unchanged.
- **The Status cell takes the page's own word for open**: the opening word of
  the Status cell on the table's open rows; `OFFEN` when there is none; refused
  when open rows use more than one word. `update_row` already demands the cell.
- **Found by key among this user's done tasks** in their own snapshot, then by
  text on a fresh read, exactly as a tick. Already open, missing or doubled is
  refused before any write.
- **"Rückgängig" ticks it back** through `undo_write`. The undo action accepts
  a logged tick or a logged reopening of a page in the snapshot, and nothing
  else. The write id lives only in the open tab, as for a tick.
- Without the grant, the done list is read only and says to remove the tick in
  OneNote.

## How it would be verified

- Tests: planning a reopening (open word, `OFFEN` default, two words refused,
  already open refused, a line's tag only), the write carrying `done: false`,
  the grant and key checks asking OneNote nothing, the undo guard accepting a
  reopening and still refusing other writes.
- Live on hosted, on the 0026/0027 test page: reopen a ticked row with a
  Status cell and a ticked line, each undone; then read the page back.
