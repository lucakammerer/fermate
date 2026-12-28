import Anthropic from "@anthropic-ai/sdk"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { cardMarkdown } from "@fermate/mcp"
import { z } from "zod"

export const AI_MODEL = "claude-sonnet-5-5"

const Cards = z.object({
  cards: z.array(
    z.object({
      type: z.enum(["basic", "reverse", "concept", "cloze", "multiline"]),
      front: z.string(),
      back: z.string(),
    }),
  ),
})

export type GeneratedCard = z.infer<typeof Cards>["cards"][number]

const SYSTEM = `You write spaced repetition flashcards from study notes.
Card types: basic (question and answer), reverse (vocabulary or terms that should be tested both ways), concept (a term and its definition), cloze (a single sentence with the key words wrapped in {{double braces}}; leave back empty) and multiline (a question whose answer is a short list; put one item per line in back).
Write in the language of the notes. Keep answers short and atomic, one fact per card, and test understanding rather than wording. Keep LaTeX math in $...$. Skip anything already phrased as a card (lines containing >>, <<, <>, :: or {{).`

export function aiAvailable(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)
}

export async function generateCards(notes: string, opts: { max?: number } = {}): Promise<GeneratedCard[]> {
  // The error of the SDK would show the key.
  const keys = [process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_AUTH_TOKEN]
  if (keys.some((key) => /[^ -~]/.test(key?.trim() ?? ""))) throw new Error("ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is not a valid key")
  const format = zodOutputFormat(Cards)
  const response = await new Anthropic().messages.create({
    model: AI_MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: "medium", format },
    messages: [{ role: "user", content: `Write at most ${opts.max ?? 12} flashcards for these notes:\n\n${notes}` }],
  })
  // Checked before the text is parsed, as the model may stop in the middle of it.
  if (response.stop_reason === "refusal") throw new Error("The model declined to generate cards for this note.")
  const text = response.content.find((block) => block.type === "text")?.text
  return text === undefined ? [] : format.parse(text).cards.filter(isCard)
}

/** One suggestion without an answer or a gap would keep the others from being added. */
function isCard(card: GeneratedCard): boolean {
  try {
    return cardMarkdown(card) !== ""
  } catch {
    return false
  }
}
