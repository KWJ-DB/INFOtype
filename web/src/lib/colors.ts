/** One colour per subject, shared by the timetable, week view, tasks and the study timer. */
export const PALETTE = ['#2f6feb', '#12a37a', '#d9465f', '#e0912b', '#8a5cf6', '#159eae', '#c2410c', '#64748b', '#db2777', '#4d7c0f'];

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
export const tint = (color: string) => ({ '--gc': color, '--gs': `color-mix(in srgb, ${color} 13%, var(--surface))` }) as React.CSSProperties;
