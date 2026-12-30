/** The summary line, how many failed in red and passed in green (Bart, 2026-12-30). */
export function SummaryText({ text }: { text: string }) {
  return text.split(/(\d+ (?:failed|passed)\b)/).map((part, i) => {
    const st = i % 2 ? (part.endsWith("failed") ? "failed" : "passed") : undefined;
    return st && !part.startsWith("0 ") ? (
      <span key={i} className="pv-tests__count" data-st={st}>
        {part}
      </span>
    ) : (
      part
    );
  });
}
