/** Extra checkout questions an organiser can add to an event. */
export interface Question { id: string; label: string; type: "text" | "select" | "checkbox"; options: string[]; required: boolean; }

export function parseQuestions(json: string | null | undefined): Question[] {
  if (!json) return [];
  try { const q = JSON.parse(json); return Array.isArray(q) ? q : []; } catch { return []; }
}

/**
 * Admin writes one question per line:
 *   Dietary requirements
 *   T-shirt size | Small, Medium, Large | required
 *   I agree to be photographed | checkbox | required
 */
export function questionsFromText(text: string): Question[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 15).map((line, i) => {
    const parts = line.split("|").map((p) => p.trim());
    const label = parts[0].slice(0, 120);
    const required = parts.some((p) => p.toLowerCase() === "required");
    const checkbox = parts.some((p) => p.toLowerCase() === "checkbox");
    const opts = parts.slice(1).find((p) => p.includes(","));
    return {
      id: `q${i + 1}`, label, required,
      type: checkbox ? "checkbox" : opts ? "select" : "text",
      options: opts ? opts.split(",").map((o) => o.trim()).filter(Boolean).slice(0, 30) : [],
    } as Question;
  });
}

export function questionsToText(qs: Question[]) {
  return qs.map((q) => [q.label, q.type === "select" ? q.options.join(", ") : q.type === "checkbox" ? "checkbox" : null, q.required ? "required" : null]
    .filter(Boolean).join(" | ")).join("\n");
}

/** Reads answers from a submitted form. Returns an error message or the answers keyed by label. */
export function readAnswers(qs: Question[], f: Record<string, string>): { answers: Record<string, string> } | { error: string } {
  const answers: Record<string, string> = {};
  for (const q of qs) {
    let v = (f[`answer_${q.id}`] || "").trim().slice(0, 500);
    if (q.type === "checkbox") v = v ? "Yes" : "";
    if (q.type === "select" && v && !q.options.includes(v)) v = "";
    if (q.required && !v) return { error: `Please answer: ${q.label}` };
    if (v) answers[q.label] = v;
  }
  return { answers };
}
