/**
 * Reads the JSON in a model's reply. Structured output is normally bare JSON, but a markdown fence or a sentence
 * around it is tolerated. Returns undefined when there is no JSON to read.
 */
export function parseJsonReply(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const candidates = [text, fenced, start >= 0 && end > start ? text.slice(start, end + 1) : undefined];
  for (const candidate of candidates) {
    if (candidate === undefined) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // Not JSON in this form; try the next one.
    }
  }
  return undefined;
}
