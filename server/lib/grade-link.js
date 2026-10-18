// @ts-check
import { many } from '../db/pool.js';

/**
 * Scores move between an assessment (out of 100) and the gradebook item linked to it. Only personal
 * gradebooks (a single student, the user) are kept in step; a class gradebook has no single score.
 */
const round2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;

/** The assessment's score was set: write it into every linked item of a personal gradebook. */
export async function scoreToGradebook(/** @type {string} */ userId, /** @type {string} */ assessmentId, /** @type {number | null} */ score, /** @type {any} */ client) {
  const items = await many(
    `SELECT i.id, i.max_score, s.id AS student_id FROM grade_items i
       JOIN grade_students s ON s.gradebook_id=i.gradebook_id
      WHERE i.assessment_id=$1 AND i.user_id=$2
        AND (SELECT count(*) FROM grade_students x WHERE x.gradebook_id=i.gradebook_id)=1`,
    [assessmentId, userId],
    client,
  );
  for (const it of items) {
    const value = score == null ? null : round2((score * Number(it.max_score)) / 100);
    await client.query(
      `INSERT INTO grade_scores(student_id,item_id,user_id,score,rubric_levels,updated_at) VALUES($1,$2,$3,$4,'{}',now())
       ON CONFLICT(student_id,item_id) DO UPDATE SET score=excluded.score, updated_at=now()`,
      [it.student_id, it.id, userId, value],
    );
    await client.query('UPDATE gradebooks SET updated_at=now() WHERE id=(SELECT gradebook_id FROM grade_items WHERE id=$1)', [it.id]);
  }
  return items.length;
}

/** Scores were entered in a gradebook: copy them to the linked assessments (personal gradebooks only). */
export async function gradebookToScores(/** @type {string} */ userId, /** @type {string} */ bookId, /** @type {any} */ client) {
  const rows = await many(
    `SELECT i.assessment_id, i.max_score, sc.score FROM grade_items i
       JOIN grade_students s ON s.gradebook_id=i.gradebook_id
       LEFT JOIN grade_scores sc ON sc.item_id=i.id AND sc.student_id=s.id
      WHERE i.gradebook_id=$1 AND i.user_id=$2 AND i.assessment_id IS NOT NULL
        AND (SELECT count(*) FROM grade_students x WHERE x.gradebook_id=i.gradebook_id)=1`,
    [bookId, userId],
    client,
  );
  for (const r of rows) {
    const value = r.score == null ? null : round2((Number(r.score) / Number(r.max_score)) * 100);
    await client.query(
      `UPDATE assessments SET score=$1, updated_at=now(),
         status=CASE WHEN $1::numeric IS NOT NULL THEN 'submitted' ELSE status END,
         progress=CASE WHEN $1::numeric IS NOT NULL THEN 100 ELSE progress END,
         submitted_at=CASE WHEN $1::numeric IS NOT NULL AND submitted_at IS NULL THEN now() ELSE submitted_at END
       WHERE id=$2 AND user_id=$3 AND score IS DISTINCT FROM $1::numeric`,
      [value, r.assessment_id, userId],
    );
  }
}

/** Where an assessment is counted, for its page. */
export function gradeLinks(/** @type {string} */ userId, /** @type {string} */ assessmentId) {
  return many(
    `SELECT g.id AS gradebook_id, g.title, g.school_year, g.semester, i.id AS item_id, i.name AS item_name, i.weight
       FROM grade_items i JOIN gradebooks g ON g.id=i.gradebook_id
      WHERE i.assessment_id=$1 AND i.user_id=$2 ORDER BY g.school_year, g.semester`,
    [assessmentId, userId],
  );
}
