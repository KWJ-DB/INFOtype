/** The long breaks between 관리 교시 (30 minutes or more) named as meals: 점심 around noon, 저녁 in the evening. */
export type MealRow = { meal: '점심' | '저녁'; start: string; end: string };
const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export function withMeals<P extends { start: string; end: string }>(list: P[]): (P | MealRow)[] {
  const out: (P | MealRow)[] = [];
  list.forEach((p, i) => {
    out.push(p);
    const next = list[i + 1];
    if (!next) return;
    const a = min(p.end), b = min(next.start);
    if (b - a < 30) return;
    const meal = a >= 10 * 60 + 30 && a < 15 * 60 ? '점심' : a >= 16 * 60 && a < 20 * 60 + 30 ? '저녁' : null;
    if (meal) out.push({ meal, start: p.end, end: next.start });
  });
  return out;
}
export const isMeal = (x: unknown): x is MealRow => typeof x === 'object' && x !== null && 'meal' in x;
