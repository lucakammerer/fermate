import { createContext, useContext, useEffect, useState, type ReactNode } from "react"

const en = {
  dashboard: "Dashboard",
  review: "Review",
  notes: "Notes",
  courses: "Courses",
  planner: "Planner",
  search: "Search",
  searchPlaceholder: "Search notes, jump to a page or run a command",
  newNote: "New note",
  noteName: "Name of the new note",
  theme: "Theme",
  dark: "Dark",
  light: "Light",
  language: "Deutsch",
  today: "Today",
  emptyNote: "Start writing. Question >> Answer makes a card, [[ links a note.",
  newCourse: "New course",
  beforeExam: "exam",
  kindBasic: "Basic",
  kindConcept: "Concept",
  kindDescriptor: "Descriptor",
  kindCloze: "Cloze",
  kindList: "List answer",
  recalled: "recalled",
  time: "time",
  keysHint: "Space show and grade Good · 1 to 4 grade · U undo",
  editCard: "Edit",
  generate: "Generate cards",
  generating: "Generating",
  addCards: "Add {n} cards",
  queue: "Queue",
  queueHint: "New cards are paced by exam dates",
  newToday: "New today",
  course: "Course",
  pageCount: "{n} pages",
  due: "Due",
  new: "New",
  reviewsToday: "Reviews today",
  streak: "Streak",
  days: "days",
  day: "day",
  retention: "Retention",
  retentionHint: "Share of mature cards remembered in the last 30 days",
  activity: "Activity",
  forecast: "Forecast",
  forecastHint: "Reviews due in the next 30 days",
  examReadiness: "Exam readiness",
  readinessHint: "Average predicted recall on exam day",
  exam: "Exam",
  examIn: "in {n} days",
  examToday: "today",
  examPast: "past",
  noExam: "No exam date",
  cards: "cards",
  startReview: "Start review",
  reviewAll: "Review all",
  nothingDue: "Nothing due. Come back later or add cards to your notes.",
  showAnswer: "Show answer",
  again: "Again",
  hard: "Hard",
  good: "Good",
  easy: "Easy",
  undo: "Undo",
  left: "left",
  reviewed: "reviewed",
  done: "Session complete",
  doneHint: "{n} cards reviewed",
  backlinks: "Backlinks",
  noBacklinks: "No notes link here yet.",
  cardsInNote: "Cards in this note",
  noCards: "No cards. Write a line like Question >> Answer.",
  saved: "Saved",
  saving: "Saving",
  unsaved: "Unsaved",
  conflict: "This note changed on disk while you were editing.",
  keepMine: "Keep mine",
  takeTheirs: "Load theirs",
  reloaded: "Reloaded from disk",
  examMode: "Exam mode",
  examModeHint: "Pace new cards and keep every review before the exam",
  targetRetention: "Target retention",
  newPerDay: "New per day",
  remaining: "remaining",
  plan: "Study plan",
  planHint: "Due reviews and +new cards per day until your exams",
  open: "Open",
  highlightNote: "Add to notes",
  highlightCard: "Make card",
  answer: "Answer",
  question: "Question",
  page: "Page",
  highlights: "Highlights",
  added: "Added",
  noFiles: "No notes yet",
  states: "New,Learning,Review,Relearning",
  commands: "Commands",
  pages: "Pages",
  results: "Results",
  goTo: "Go to",
  toggleTheme: "Toggle theme",
  toggleLanguage: "Switch to German",
  vault: "Vault",
  menu: "Menu",
  close: "Close",
  space: "Space",
  of: "of",
  notFound: "Not found",
}

type Dict = typeof en
export type Key = keyof Dict

const de: Dict = {
  dashboard: "Übersicht",
  review: "Lernen",
  notes: "Notizen",
  courses: "Kurse",
  planner: "Lernplan",
  search: "Suche",
  searchPlaceholder: "Notizen durchsuchen, Seite öffnen oder Befehl ausführen",
  newNote: "Neue Notiz",
  noteName: "Name der neuen Notiz",
  theme: "Darstellung",
  dark: "Dunkel",
  light: "Hell",
  language: "English",
  today: "Heute",
  emptyNote: "Einfach losschreiben. Frage >> Antwort wird eine Karte, [[ verlinkt eine Notiz.",
  newCourse: "Neuer Kurs",
  beforeExam: "Prüfung",
  kindBasic: "Frage",
  kindConcept: "Begriff",
  kindDescriptor: "Eigenschaft",
  kindCloze: "Lückentext",
  kindList: "Liste",
  recalled: "gewusst",
  time: "Zeit",
  keysHint: "Leertaste zeigen und Gut · 1 bis 4 bewerten · U rückgängig",
  editCard: "Bearbeiten",
  generate: "Karten generieren",
  generating: "Generiert",
  addCards: "{n} Karten hinzufügen",
  queue: "Warteschlange",
  queueHint: "Neue Karten werden nach Prüfungsterminen getaktet",
  newToday: "Neu heute",
  course: "Kurs",
  pageCount: "{n} Seiten",
  due: "Fällig",
  new: "Neu",
  reviewsToday: "Wiederholungen heute",
  streak: "Serie",
  days: "Tage",
  day: "Tag",
  retention: "Behaltensquote",
  retentionHint: "Anteil gefestigter Karten, die du in den letzten 30 Tagen gewusst hast",
  activity: "Aktivität",
  forecast: "Vorschau",
  forecastHint: "Fällige Wiederholungen der nächsten 30 Tage",
  examReadiness: "Prüfungsbereitschaft",
  readinessHint: "Durchschnittliche erwartete Erinnerung am Prüfungstag",
  exam: "Prüfung",
  examIn: "in {n} Tagen",
  examToday: "heute",
  examPast: "vorbei",
  noExam: "Kein Prüfungstermin",
  cards: "Karten",
  startReview: "Lernen starten",
  reviewAll: "Alles lernen",
  nothingDue: "Nichts fällig. Schau später wieder vorbei oder schreib neue Karten.",
  showAnswer: "Antwort zeigen",
  again: "Nochmal",
  hard: "Schwer",
  good: "Gut",
  easy: "Leicht",
  undo: "Rückgängig",
  left: "übrig",
  reviewed: "wiederholt",
  done: "Sitzung beendet",
  doneHint: "{n} Karten wiederholt",
  backlinks: "Rückverweise",
  noBacklinks: "Noch keine Notiz verweist hierher.",
  cardsInNote: "Karten in dieser Notiz",
  noCards: "Keine Karten. Schreib eine Zeile wie Frage >> Antwort.",
  saved: "Gespeichert",
  saving: "Speichert",
  unsaved: "Ungespeichert",
  conflict: "Diese Notiz wurde auf der Festplatte geändert, während du sie bearbeitet hast.",
  keepMine: "Meine behalten",
  takeTheirs: "Neu laden",
  reloaded: "Von der Festplatte neu geladen",
  examMode: "Prüfungsmodus",
  examModeHint: "Neue Karten takten und jede Wiederholung vor die Prüfung legen",
  targetRetention: "Ziel-Behaltensquote",
  newPerDay: "Neue pro Tag",
  remaining: "übrig",
  plan: "Lernplan",
  planHint: "Fällige Wiederholungen und +neue Karten pro Tag bis zu deinen Prüfungen",
  open: "Öffnen",
  highlightNote: "Zu Notizen",
  highlightCard: "Karte erstellen",
  answer: "Antwort",
  question: "Frage",
  page: "Seite",
  highlights: "Markierungen",
  added: "Hinzugefügt",
  noFiles: "Noch keine Notizen",
  states: "Neu,Lernend,Wiederholung,Neu lernend",
  commands: "Befehle",
  pages: "Seiten",
  results: "Treffer",
  goTo: "Gehe zu",
  toggleTheme: "Darstellung wechseln",
  toggleLanguage: "Auf Englisch wechseln",
  vault: "Vault",
  menu: "Menü",
  close: "Schließen",
  space: "Leertaste",
  of: "von",
  notFound: "Nicht gefunden",
}

export type Lang = "en" | "de"
const dicts: Record<Lang, Dict> = { en, de }

interface I18n {
  lang: Lang
  t: (k: Key, vars?: Record<string, string | number>) => string
  toggle: () => void
  locale: string
}

const Ctx = createContext<I18n | null>(null)

function initial(): Lang {
  const saved = localStorage.getItem("gyrus.lang")
  if (saved === "en" || saved === "de") return saved
  return navigator.language.toLowerCase().startsWith("de") ? "de" : "en"
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(initial)
  useEffect(() => {
    localStorage.setItem("gyrus.lang", lang)
    document.documentElement.lang = lang
  }, [lang])
  const t = (k: Key, vars?: Record<string, string | number>) => {
    let s = dicts[lang][k]
    if (vars) for (const [n, v] of Object.entries(vars)) s = s.replace(`{${n}}`, String(v))
    return s
  }
  return (
    <Ctx.Provider value={{ lang, t, toggle: () => setLang((l) => (l === "en" ? "de" : "en")), locale: lang === "de" ? "de-DE" : "en-GB" }}>
      {children}
    </Ctx.Provider>
  )
}

export function useI18n(): I18n {
  const v = useContext(Ctx)
  if (!v) throw new Error("I18nProvider missing")
  return v
}
