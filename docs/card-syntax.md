# Card syntax

Fermate reads flashcards straight out of your Markdown, using RemNote's syntax. A card is a list item, paragraph or heading that contains one of the delimiters below. Everything else in the note stays a note.

## Single line

| You write | Cards | Front, back |
| --- | --- | --- |
| `Question >> Answer` | 1 | Question, Answer |
| `Answer << Question` | 1 | Question, Answer (written the other way round) |
| `Term <> Translation` | 2 | Term, Translation and Translation, Term |
| `Term :: Definition` | 2 | a concept, tested in both directions |
| `Property ;; Value` | 1 | a descriptor; the front shows the parent item, as in `Mitochondria › Function` |

Spaces around the delimiter are optional. Lines without an empty line between them are one paragraph and so one card, so write several cards as list items.

## Multi-line answers

End the line with a three character delimiter and put the answer in the indented children:

```markdown
- Axioms of a vector space >>>
  - (V, +) is an abelian group
  - 1 · v = v
  - distributivity in both arguments
```

`>>>` asks forward, `<<<` backward, `<><` both ways, `:::` and `;;;` make concept and descriptor cards. A two character delimiter at the end of a line with children works the same way.

For an ordered list answer use `>>1.`:

```markdown
- The five pipeline stages >>1.
  - Instruction fetch
  - Instruction decode
  - Execute
  - Memory access
  - Write back
```

## Cloze

Wrap the hidden part in double braces:

```markdown
- The eigenvalues of $A$ are the {{roots of $\chi_A$}}.
- A basis is a {{linearly independent}} {{generating set}}.
```

Every `{{...}}` becomes its own card, with the other clozes shown. To hide several parts together use Anki numbering: `{{c1::first}} and {{c1::second}}`. A block with a cloze never becomes a `>>` card, even if it also contains a delimiter.

## Math, code and links

- `$inline$` and `$$display$$` math is rendered with KaTeX on both sides of a card.
- Delimiters inside inline code, math, wikilinks and URLs are ignored, so `` `a >> b` `` and `[[Note::Section]]` stay text. Fenced code blocks never contain cards.
- `::` outside code always makes a concept card. This conflicts with Dataview's inline fields; Fermate follows RemNote here.

## Card ids

When you first review a card, Fermate appends a block id to its line:

```markdown
- Rank-nullity theorem >> dim V = dim ker f + dim im f ^g-k2m9xq
```

The id is a normal Obsidian block id, so `[[Linear Maps#^g-k2m9xq]]` links to the card. It keeps the review history attached when you edit or move the card. Cards you never reviewed carry no id, and Fermate does not touch their files. Cards created by agents or by Anki sync get an id immediately. If a line already has an id (`^my-id`), that id is used.

## Courses and exam mode

A folder with a `course.md` is a course. Its frontmatter controls scheduling for every card inside:

```yaml
---
title: Linear Algebra
exam: 2026-11-09
exam_mode: true
retention: 0.9
new_per_day: 20
---
```

| Key | Default | Meaning |
| --- | --- | --- |
| `exam` | none | exam date, `YYYY-MM-DD` |
| `exam_mode` | on when `exam` is set | keep every review before the exam and introduce all new cards in time |
| `retention` | 0.9 | FSRS target retention for this course, from 0.7 to 0.99 |
| `new_per_day` | 20 | daily new card limit. Exam mode raises it when needed, never lowers it |

## Reviews

Reviews are appended to `.fermate/reviews.jsonl`, one JSON object per line:

```json
{"id":"rmh3x2k9f1a","key":"g-k2m9xq:f","rating":3,"ts":"2026-10-19T08:12:44.120Z","ms":5200,"src":"web"}
```

The key is the block id plus a variant: `f` forward, `b` backward, `c1`, `c2`, ... for cloze groups. Ratings are 1 again, 2 hard, 3 good, 4 easy. Undo appends `{"id":"...","undo":"<review id>"}`. The schedule is rebuilt from this log with FSRS, so the file is all you need to back up your progress.

When two devices review offline, a folder sync may keep a second log next to it, such as `reviews.sync-conflict-*.jsonl` or `reviews (conflicted copy).jsonl`. Fermate reads every `.fermate/reviews*.jsonl` and counts each review once. Keep these copies: they can hold reviews that are nowhere else.
