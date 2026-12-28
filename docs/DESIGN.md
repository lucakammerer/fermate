# Design

Fermate (this repository) and the second app look alike and read alike. Only the hue and the picture differ. The parts live in one plain CSS file, `apps/web/src/design.css`, with `fonts/` next to it. The other app copies both as they are, so a change is made here first.

The goal is a familiar app that nobody has to explain. When in doubt, take the part that people know from other apps, and leave out what nobody asked for.

## Rules

1. **One dark main button per view** (`.btn`). Everything else is quiet (`.btn.alt`) or plain text. A dialog on top counts as its own view.
2. **An empty view names the next step**: one sentence, one button (`.empty`). `pnpm e2e` checks both rules on every page, also with an empty vault.
3. No hints, tours, badges, counters or adverts that nobody asked for. A number is there because somebody acts on it, a chart too.
4. Icons come with text. An icon alone needs an `aria-label` and has to be one everybody knows: plus, cross, three dots, menu, on the phone also the arrow back for undo.
5. What is needed rarely goes into the "..." menu of the thing it belongs to, with words.
6. Names, questions before deleting and errors use the own dialog (`lib/dialog.ts`), never `prompt`, `confirm` or `alert`. What was deleted can be undone in the message that says so.
7. Phone: nothing scrolls sideways except the row of tabs and what is inside `.scroll`. Everything to tap is at least 44 px high. Nothing depends on a mouse over it.
8. Accent is for marks: the arrow of a card, a bar, an icon, the ring of the focus. It is too light for words, errors use `--bad`.
9. No gradients, no uppercase labels, no type above 36 px in the app.
10. Fonts, pictures and scripts come from the own server.

## Tokens

Put `data-app="fermate"` or `data-app="folder"` on `<html>`. The theme follows the system. `data-theme="light"` or `"dark"` on the same element overrules it.

| Token | Light | Dark | For |
| --- | --- | --- | --- |
| `--ink` | `#191816` | `#f1efeb` | text, main button |
| `--mute` | `#6d6962` | `#a19c94` | second line, labels |
| `--line` | `#e9e6e0` | `#33312e` | borders |
| `--panel` | `#ffffff` | `#1d1c1a` | work area, dialogs, active tab |
| `--soft` | `#f6f4f0` | `#272523` | quiet button, row under the mouse |
| `--hover` | ink 5.5 % | white 7 % | rows on the frame |
| `--ok`, `--bad` | `#2f7d4f`, `#a8321f` | `#79c797`, `#f2917c` | done, errors and deleting |
| `--frame` | fermate `#efe6da`, folder `#dfe7e8` | `#2a241e`, `#1f2829` | frame, sidebar, tabs |
| `--accent` | `#c2622d`, `#27697a` | `#eb9560`, `#74bccd` | marks |
| `--tint` | `#fbeee2`, `#e6f1f3` | `#3a2a1e`, `#1e3338` | cards in the text, notices |
| `--frame-mute` | `#625e57`, `#5a605f` | `#a19c94` | `--mute` on the frame |
| `--photo` | set by each app | | picture behind `.hero` |

`design.test.ts` checks that all text reaches 4.5 to 1 on every ground.

**Type.** Inter 400, 500 and 600 for everything, Newsreader 500 for headings only. Body 14/1.5, notes 16/1.65, small 13, labels 12. Headings: view 34, note 36, question 34 (over 80 characters 26 on the phone, long texts and lists 22, phone 20), picture card 32, section 21, card 19, column 17.

**Sizes.** Sidebar 244, tab row 46 (touch 52), work area up to 1000, note up to 760, learning up to 680. Radii: work area and card 14, dialog 16, tile and menu 12, button and field 10, row and tab 9. Icons 18 with a stroke of 1.6 (`<Icon className="icon" />`), 15 in tabs. The phone layout starts at 820.

## Parts

```html
<div class="app">
  <aside class="side">
    <a class="brand"><span class="mark"><svg/></span>Fermate</a>
    <button class="search"><svg class="icon"/>Suchen<kbd>⌘K</kbd></button>
    <a class="nav on"><svg class="icon"/>Heute<small>33</small></a>
    <div class="side-list"> <!-- only this scrolls: search and settings stay in sight -->
    <div class="lab">Kurse</div>
    <div class="with"><a class="nav">Linear Algebra<small>21 Tage</small></a><button class="more" aria-label="Mehr"><svg class="icon"/></button></div>
    <a class="nav sub" style="--depth: 0">Vector Spaces</a>
    </div>
    <div class="foot"><a class="nav"><svg class="icon"/>Einstellungen</a></div>
  </aside>
  <div class="main">
    <div class="tabs"><button class="menu-open"/><div class="tab-list"><div class="tab on"><a><svg class="icon"/>Heute</a><button class="shut"/></div></div><button class="tab-new"/></div>
    <div class="panels"><main class="panel"> a view </main></div>
  </div>
</div>
```

```html
<!-- A view -->
<div class="in">
  <div class="head"><div><h1>Heute</h1><p>Sonntag, 27. Dezember</p></div><button class="btn alt">Neue Notiz</button></div>
  <div class="g2"><div class="card hero"><h2>33 Karten warten</h2><p>3 fällig, 30 neu</p><a class="btn">Lernen starten</a></div><div class="card"><h2>Prüfungen</h2></div></div>
  <div class="sec"><h2>Weitermachen</h2><div class="g3"><a class="tile"><svg class="icon ic"/><b>Eigenvalues</b><span class="m">Linear Algebra</span></a></div></div>
</div>

<!-- Row with a bar, notice, nothing to show -->
<div class="row"><div><div class="split"><b class="b">Linear Algebra</b><span class="m">in 21 Tagen</span></div><div class="bar"><i style="width: 58%"></i></div></div></div>
<div class="warn" role="alert"><span>Noch nicht gespeichert.</span><button class="btn alt">Neu laden</button></div>
<div class="empty"><h1>Nichts gefunden</h1><p>Ein Satz, was als Nächstes hilft.</p><button class="btn">Neue Notiz</button></div>

<!-- Note with a column, learning -->
<div class="note"><div class="in"></div><aside class="insp"><h3>Karten in dieser Notiz</h3><a class="mini">Eigenwert<p>Faktor λ</p></a></aside></div>
<div class="note alone"><div class="in">a note or PDF without a column</div></div>
<button class="btn bare"><svg class="icon"/>PDF daneben</button> <!-- quiet, above a note -->
<a class="btn bare"><svg class="icon"/><span>Prüfung: 17. Jan.<span class="wide-word">, in 21 Tagen</span></span></a> <!-- .wide-word is gone on a phone -->
<span class="fc">Eigenwert<span class="arr">→</span>Faktor λ</span>
<div class="rev">
  <div class="top"><div class="bar"><i style="width: 27%"></i></div><span class="m">9 von 33 fertig, 2 noch einmal</span><button class="btn bare icon-only" aria-label="Mehr"><svg class="icon"/></button></div>
  <div class="q"><p class="m">Linear Algebra, Eigenvalues</p><h1>Frage</h1><div class="ans">Antwort</div></div>
  <div class="act"><div class="rate"><button>Gut<span>5 Tage</span></button></div></div> <!-- stays in view below a long card -->
</div>

<!-- Fields -->
<label class="field"><span>Name</span><input class="input" /><small class="m">Ein Satz, wenn der Name nicht reicht.</small></label>
<select class="input"><option>90 %</option></select>
<div class="row"><label class="b" for="exam">Prüfungstermin</label><input id="exam" type="date" class="input" style="width: auto" /></div> <!-- a setting: words on the left, field on the right -->
<div class="pick" role="group"><button aria-pressed="true">Hell</button><button aria-pressed="false">Dunkel</button></div>
<input type="checkbox" role="switch" class="switch" />

<!-- Table -->
<div class="scroll"><table class="table"><thead><tr><th>Name</th></tr></thead><tbody><tr class="go"><td>Mitschrift.md</td></tr></tbody></table></div>

<!-- All of these are a native <dialog> opened with showModal() -->
<dialog class="dialog"><h2>Notiz löschen?</h2><p>Ein Satz, was dabei geschieht.</p><div class="acts"><button class="btn alt">Abbrechen</button><button class="btn del">Löschen</button></div></dialog>
<dialog class="menu"><button role="menuitem"><svg class="icon"/>Umbenennen</button></dialog>
<div role="status"><div class="toast">Gelöscht: Caches<button>Rückgängig</button></div></div>
<dialog class="find">search window</dialog> <dialog class="sheet">sidebar on the phone</dialog>
```

In React the parts with behaviour are `components/Dialog.tsx` (`Modal`, focus goes in and comes back, Escape, Tab stays inside, a click beside it closes), `lib/dialog.ts` (`ask`, `sure`, `tell`, `openMenu`, `say`, with a second argument for "undo") and `lib/tabs.ts`.

## Name, mark, icon

The name stands only in `brand.json`. TypeScript reads it as `APP_NAME` from `@fermate/core`, Rust with `fermate_core::app_name()`, Vite puts it into the page and the manifest. A test finds every other place. It is provisional. The repository, packages, commands, `.fermate`, storage keys, the Anki deck and ids keep "fermate".

The mark is a circle with one fold of the brain in it, on an ink square with round corners. `public/icon.svg` and `.mark` show the same.

## Words

Short, plain and informal ("du"). Say what happens, not how it works inside. No em dashes, no exclamation marks. A button says what it does.

| German | English | Not |
| --- | --- | --- |
| Heute | Today | Dashboard |
| Lernen | Study | Review, Session |
| Lernplan | Study plan | Planner |
| Kurs, Prüfung | Course, exam | Deck, deadline |
| Notiz, Karte | Note, card | Dokument, Flashcard, Item |
| fällig, neu | due, new | overdue |
| Nochmal, Schwer, Gut, Einfach | Again, Hard, Good, Easy | |
| Suchen | Search | Command palette |
| Einstellungen | Settings | Preferences |
| Neue Notiz, Umbenennen, Verschieben, Löschen | New note, Rename, Move, Delete | |
| Speichern, Abbrechen, Schließen | Save, Cancel, Close | OK |
| Gerät, aktuell, wird abgeglichen (the second app) | Device, up to date, syncing | Node, Peer |
