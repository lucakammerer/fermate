# Design

One sidebar, one bar with the path, one content. Whoever has used a file manager or a mail program knows where everything is. When in doubt, take the part people know and leave out what nobody asked for.

## Rules

1. You always see where you are: the row in the sidebar and the path in the bar. There are no tabs.
2. The font of the system. No serifs, no gradients, no labels in capitals, no badges. Only the photo on the website fades into the page like fog.
3. Words say what something is or does. No advertising, no exclamation marks, no dashes as a pause.
4. One main button in each view. Everything else is quiet.
5. Deleting does not ask, the message about it takes it back. Only deleting for good asks.
6. An empty view says in one sentence what comes next.
7. Light, dark and the setting of the system. Both have a contrast of at least 4.5 to 1 for text.
8. On a phone the areas are in a bar at the bottom. Everything to tap is at least 44 px high, nothing scrolls sideways, nothing depends on a mouse.
9. Everything works with the keyboard and shows the focus. An icon without words has an `aria-label`.
10. Fonts, pictures and scripts come from the own server.

## Values

They stand at the top of `apps/web/src/app.css`; the website has its own copy in `apps/web/site/site.css`.

| | Light | Dark |
| --- | --- | --- |
| Text, second line | `#1d1d1f`, `#6b6b70` | `#f5f5f7`, `#a0a0a6` |
| Frame, content, quiet ground | `#efeeec`, `#ffffff`, `#f6f5f3` | `#181716`, `#202223`, `#2b2a28` |
| Accent, ground of a card | `#935708`, `#f8efdf` | `#f0b765`, `#3a2e1b` |

The main button has the colour of the text. The accent marks things: a card in a note, the page you are on, the focus. Sizes: sidebar 256, bar 52, reading width up to 820, body 15, title 30, notes 16.5. Corners: content 14, cards and dialogs 18, rows 9, buttons 10. The phone layout begins at 820.

The sign is a fermata, `#191713` on `#f4b92f`, flat and in these two colours only. The original is `apps/web/public/icon.svg`. `icon-maskable-512.png` is only for systems that cut the shape themselves.

## Website

The first screen is the photo from Today, by day in the morning and with the dark theme at dusk. The window with the demo stands in it, and below the window the photo ends in fog. There is no second picture and no second accent: the photo is the head and the foot of the page and stands nowhere else.

- The window is 1080 wide, and three quarters of the page where that is more. The app in it is laid out as in the full window, so on every big screen it has three quarters of its size. The words stay in their column.
- Words stand on the sky, where the photo is light and calm. The title is at most 58, weight 600.
- The bar has no ground of its own until the title goes below it.
- One block shows what the app does: a list, and next to it one stage in `--frame`, the frame of the app, without a gradient. All scenes fill the same frame on it. On a phone each scene is below its point.
- A scene shows something the app does, with its look. Its words come from the notes in `demo/` in the language of the page, its numbers from the core, and `site.test.ts` checks both.
- Every scene makes sense as a still picture. It plays once when it comes into view, or fills the window, and then stays as it is; its point in the list plays it again. It ends for good as soon as a visitor does something in it. Scrolling over it does not count.
- Without a script the page shows no demo and nothing that would be dead. Printed, all scenes are finished and the photo is gone.
- The end of the page also says what does not work yet, with the list from the README.

`hills.webp` and `hills-tall.webp` for phones are cut from `apps/web/src/photo.jpg`, lighter and less brown, with warm shadows, a smooth sky and without birds and masts.

## Motion

Motion shows where something comes from. If it shows nothing, there is none.

- The app is there at once. No building up in steps, no jumping, no loading picture under 300 ms.
- Deeper comes from the right, back comes from the left. The mark in the sidebar slides to its new row.
- When you start to study, the card on Today moves to the place of the first question, and closing goes the same way back.
- From the website the window grows into the app. Both pages give it the same `view-transition-name`.
- On the website the window rises once when the page loads, in 680 ms. It is visible from the first picture and does not rise on the way back from the app.
- One spring for all, between 200 and 500 ms: `--sp` goes a little too far and comes back, `--sm` does not.
- Every motion can be interrupted. Input never waits for one.
- With `prefers-reduced-motion` a short fade is all that is left.

Check a new transition by stopping it: pause `document.getAnimations()` at 25, 50 and 75 % and look at the picture. No hard edge, no text twice, no jump at the end.

## Words

Short, plain, informal in German. A button says what it does.

| German | English | Not |
| --- | --- | --- |
| Heute | Today | Dashboard |
| Lernen | Study | Review, Session |
| Kurs, Prüfung | Course, exam | Deck, deadline |
| Notiz, Karte | Note, card | Document, flashcard, item |
| fällig, neu | due, new | overdue |
| Nochmal, Schwer, Gut, Leicht | Again, Hard, Good, Easy | |
| Suchen, Einstellungen | Search, Settings | Command palette, Preferences |
| Speichern, Abbrechen, Rückgängig | Save, Cancel, Undo | OK |
