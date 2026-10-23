/** One colour per subject, shared by the timetable, week view, tasks and the study timer. */
export const PALETTE = ['#86acd7', '#8bbca3', '#d9a099', '#b6a4d8', '#d7b77c', '#8fc5bf', '#d6a1b6', '#aaa5bc'];

export function subjectColor(subjects: string[], name: string | null | undefined) {
  if (!name) return '#6a707a';
  const exact = subjects.indexOf(name);
  if (exact >= 0) return PALETTE[exact % PALETTE.length];
  const partial = subjects.findIndex((s) => name.includes(s) || s.includes(name));
  if (partial >= 0) return PALETTE[partial % PALETTE.length];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[(subjects.length + (h % 4)) % PALETTE.length];
}

/** CSS variables for a tinted block in a given colour. */
export const tint = (color: string) => ({ '--gc': color, '--gs': `color-mix(in srgb, ${color} 20%, var(--surface))` }) as React.CSSProperties;
