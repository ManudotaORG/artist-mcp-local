# 0026 — The musician changes a task's Frist (and later Priorität) from the task view

Status: **accepted 2026-12-15** by the owner, built the same day, verified on
hosted 2026-12-16/17 (a Frist and a Priorität each changed and undone). Extends [0023](0023-ticking-from-the-task-view.md), which left "no Frist,
no other cell beyond the Status cell the tick requires" for a later decision.
This is that decision, for the Frist and for Priorität once a table has that
column.

## Why

The musician sees a due date in the view that is wrong or has moved. Today
they open the page in OneNote, find the row and retype the cell, or ask in a
chat that then calls `update_row`. The owner asked for the view to do it, and
for it to be the first of several fields (Priorität next), not a one-off.

## What this does, and only this

**One click on "Speichern" changes one cell of one open task row, in one call,
and offers to undo it.** Everything 0023 decided about a tick holds here:

- **No new operation and no new capability.** `update_row` with `set` already
  changes a task row's cells by header name, with every other row carried and
  checked after the write, and `undo_write` reverses it. The operation table
  in `dispatch.ts` is not edited and no migration clears `write_grants`.
- **The same grant, checked by the view first:** `onenote-edit`, read per
  request. Without it there is no editor, exactly as there is no tick box.
- **Attended.** The click is the musician's request; nothing asks first.
  Nothing here changes what an unattended run may do.
- **The snapshot only names the task.** The form sends the task's key and the
  field's id; the server looks the task up in this user's own snapshot and
  plans the write from a fresh read of the page.

What is new:

- **The cell must still say what the view showed.** The snapshot can be a day
  old, and the musician may have changed the Frist in OneNote since. The view
  sends nothing but the key; the server takes the cell's text from the
  snapshot and refuses if the page now says something else ("Frist wurde
  inzwischen auf der Seite geändert (jetzt: …)"). A change made in OneNote is
  never overwritten unseen.
- **A Frist is written as `dd.mm.yyyy`**, the shape the Zeitplan (0021) reads.
  The date picker cannot write a span, "spät." or a rule; a cell holding one is
  replaced whole, the old text is shown beside the result ("war: …"), and
  "Rückgängig" puts it back.
- **Priorität is one of Hoch, Mittel, Niedrig**, the values the owner set for
  that column. Its editor appears only on tasks whose table has the column.
- **No clearing.** `update_row` never empties a cell, so neither does the view.
- **Undo is limited to field changes.** "Rückgängig" sends a write id, and the
  server accepts it only for a write in this user's own log, on a page in their
  snapshot, that changed exactly one cell, in an editable column, and left the
  tick alone. A tick is not a field change and a field change is not a tick.
- **Table rows only.** A task on a line has no cells; the view offers no
  editor there.

## Adding a field

`apps/web/src/lib/task-fields.ts` lists the fields: id, column header, label,
and kind (a date, or a choice of values). An entry there gives every task whose
table has that column an editor, and makes a change to it undoable. A field of
another kind needs its input and its `cellValue` rule there, and a sentence in
this record.

## Repointing later

The view writes through a small `TaskWriter` (`task-field-view.ts`) whose one
implementation is the task's OneNote row. If tasks move to a database
(explored 2026-12-15, deferred until the musician is on Google MCP), that is a second
writer, and the editor, the field list and the action stay as they are.
