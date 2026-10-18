// @ts-check
/**
 * Gradebook arithmetic: rubric totals, weighted conversion (환산점수), letter grades,
 * ranks and per-item statistics. Pure functions, shared with tests.
 */

/** @typedef {{ criterion: string, levels: { label: string, points: number }[] }} RubricCriterion */
/** @typedef {{ id: string, name: string, kind: string, weight: number, max_score: number, rubric: RubricCriterion[] }} GradeItem */
/** @typedef {{ id: string, name: string, number: number | null }} GradeStudent */
/** @typedef {{ student_id: string, item_id: string, score: number | null, rubric_levels: Record<string, number> }} GradeScore */
/** @typedef {{ scale: string, cutoffs: Record<string, number>, round_digits: number }} GradebookSettings */

export const SCALES = /** @type {const} */ ({
  'A-E': { letters: ['A', 'B', 'C', 'D', 'E'], defaults: { A: 90, B: 80, C: 70, D: 60 } },
  'A-C': { letters: ['A', 'B', 'C'], defaults: { A: 80, B: 60 } },
  'P/F': { letters: ['P', 'F'], defaults: { P: 60 } },
});

export function defaultCutoffs(/** @type {string} */ scale) {
  return { .../** @type {any} */ (SCALES)[scale]?.defaults ?? SCALES['A-E'].defaults };
}

/** Normalise user supplied cutoffs into a strictly descending, complete set for the scale. */
export function normalizeCutoffs(/** @type {string} */ scale, /** @type {Record<string, unknown>} */ input) {
  const spec = /** @type {any} */ (SCALES)[scale] ?? SCALES['A-E'];
  const out = /** @type {Record<string, number>} */ ({});
  let previous = Infinity;
  for (const letter of spec.letters.slice(0, -1)) {
    const raw = Number(input?.[letter]);
    const value = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : spec.defaults[letter];
    if (value >= previous) throw new Error(`${letter} 기준 점수는 상위 등급보다 낮아야 합니다.`);
    out[letter] = value;
    previous = value;
  }
  return out;
}

export function letterFor(/** @type {number} */ percent, /** @type {string} */ scale, /** @type {Record<string, number>} */ cutoffs) {
  const spec = /** @type {any} */ (SCALES)[scale] ?? SCALES['A-E'];
  for (const letter of spec.letters.slice(0, -1)) if (percent >= (cutoffs[letter] ?? spec.defaults[letter])) return letter;
  return spec.letters[spec.letters.length - 1];
}

/** Maximum attainable raw points for an item. */
export function itemMax(/** @type {GradeItem} */ item) {
  if (item.rubric?.length) return item.rubric.reduce((sum, c) => sum + Math.max(0, ...c.levels.map((l) => Number(l.points) || 0)), 0);
  return Number(item.max_score) || 0;
}

/** Raw points for one student on one item, or null when not yet entered. */
export function itemRaw(/** @type {GradeItem} */ item, /** @type {GradeScore | undefined} */ score) {
  if (!score) return null;
  if (item.rubric?.length) {
    let total = 0;
    for (let i = 0; i < item.rubric.length; i++) {
      const levelIndex = score.rubric_levels?.[String(i)];
      const level = levelIndex == null ? undefined : item.rubric[i].levels[levelIndex];
      if (!level) return null;
      total += Number(level.points) || 0;
    }
    return total;
  }
  return score.score == null ? null : Number(score.score);
}

const round = (/** @type {number} */ n, /** @type {number} */ digits) => {
  const f = 10 ** Math.max(0, Math.min(3, digits));
  return Math.round(n * f) / f;
};

/**
 * @param {GradebookSettings} book
 * @param {GradeItem[]} items
 * @param {GradeStudent[]} students
 * @param {GradeScore[]} scores
 */
export function computeGradebook(book, items, students, scores) {
  const digits = Number.isFinite(book.round_digits) ? book.round_digits : 1;
  const weightSum = items.reduce((s, i) => s + (Number(i.weight) || 0), 0);
  const byKey = new Map(scores.map((s) => [`${s.student_id}:${s.item_id}`, s]));
  const maxes = new Map(items.map((i) => [i.id, itemMax(i)]));

  const rows = students.map((student) => {
    let total = 0;
    let enteredWeight = 0;
    let complete = items.length > 0;
    /** @type {Record<string, { raw: number | null, max: number, converted: number | null }>} */
    const cells = {};
    for (const item of items) {
      const max = /** @type {number} */ (maxes.get(item.id));
      const raw = itemRaw(item, byKey.get(`${student.id}:${item.id}`));
      const converted = raw == null || max <= 0 ? null : (Math.min(raw, max) / max) * (Number(item.weight) || 0);
      if (converted == null) complete = false;
      else {
        total += converted;
        enteredWeight += Number(item.weight) || 0;
      }
      cells[item.id] = { raw, max, converted: converted == null ? null : round(converted, digits + 1) };
    }
    const percent = weightSum > 0 ? (total / weightSum) * 100 : 0;
    return {
      student_id: student.id,
      cells,
      total: round(total, digits),
      percent: round(percent, digits),
      enteredWeight,
      complete,
      // 성취도 follows the 원점수: the total rounded to a whole number, as on 나이스.
      letter: complete ? letterFor(Math.round(percent), book.scale, book.cutoffs) : null,
      rank: /** @type {number | null} */ (null),
    };
  });

  const ranked = rows.filter((r) => r.complete).sort((a, b) => b.total - a.total);
  ranked.forEach((r, i) => {
    r.rank = i > 0 && ranked[i - 1].total === r.total ? /** @type {number} */ (ranked[i - 1].rank) : i + 1;
  });

  const itemStats = items.map((item) => {
    const values = rows.map((r) => r.cells[item.id].raw).filter((v) => v != null).map(Number);
    const avg = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
    return {
      item_id: item.id,
      max: maxes.get(item.id),
      count: values.length,
      average: avg == null ? null : round(avg, digits),
      highest: values.length ? Math.max(...values) : null,
      lowest: values.length ? Math.min(...values) : null,
    };
  });

  const letters = (/** @type {any} */ (SCALES)[book.scale] ?? SCALES['A-E']).letters;
  const distribution = Object.fromEntries(letters.map((/** @type {string} */ l) => [l, rows.filter((r) => r.letter === l).length]));
  const completeTotals = ranked.map((r) => r.total);

  return {
    weightSum: round(weightSum, 2),
    weightsValid: Math.abs(weightSum - 100) < 0.001,
    rows,
    itemStats,
    distribution,
    summary: {
      students: students.length,
      complete: ranked.length,
      average: completeTotals.length ? round(completeTotals.reduce((a, b) => a + b, 0) / completeTotals.length, digits) : null,
      highest: completeTotals.length ? completeTotals[0] : null,
      lowest: completeTotals.length ? completeTotals[completeTotals.length - 1] : null,
    },
  };
}
