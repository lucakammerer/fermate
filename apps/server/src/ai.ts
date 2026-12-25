import Anthropic from "@anthropic-ai/sdk"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { cardMarkdown } from "@gyrus/mcp"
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

export async function generateCards(notes: string, opts: { max?: number; client?: Anthropic } = {}): Promise<GeneratedCard[]> {
  const client = opts.client ?? new Anthropic()
  const response = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: "medium", format: zodOutputFormat(Cards) },
    messages: [{ role: "user", content: `Write at most ${opts.max ?? 12} flashcards for these notes:\n\n${notes}` }],
  })
  if (response.stop_reason === "refusal") throw new Error("The model declined to generate cards for this note.")
  return (response.parsed_output?.cards ?? []).filter(isCard)
}

/** One suggestion without an answer or a gap would keep the others from being added. */
function isCard(card: GeneratedCard): boolean {
  try {
    return cardMarkdown(card) !== ""
  } catch {
    return false
  }
}
