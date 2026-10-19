// @ts-check
/** Sorting calendar items: exams and performance assessments, and 학교 / 학원 / 집 / 대회. */

const EXAM = /기말|중간|고사|시험|모의|지필|월말|단원평가|평가고사/;
const PERFORMANCE = /수행|발표|실험|보고서|제출|포트폴리오|토론|듣기평가|퀴즈|과제|마감|실기|논술|서술형|쪽지|테스트|평가|프로젝트|조별|모둠|독후감|감상문|작문|말하기|면접/;

/** Is this calendar item an exam or a performance assessment? Returns null for anything else. */
export function classify(/** @type {string} */ title) {
  if (EXAM.test(title)) return /** @type {'exam'} */ ('exam');
  if (PERFORMANCE.test(title)) return /** @type {'performance'} */ ('performance');
  return null;
}

/** Which of 학교 / 학원 / 집 / 대회 an event belongs to, from its title and calendar name. */
export function categoryOf(/** @type {string} */ title, /** @type {string} */ calendar = '') {
  const t = `${title} ${calendar}`;
  if (/대회|경진|올림피아드|콘테스트|공모전|챌린지|해커톤|경연|대전|예선|본선|결선|시상/.test(t)) return '대회';
  if (/학원|샘|쌤|선생님|과외|강의|인강|ET\b|틀잡|지대연|김채원|손샘|릴라|클리닉|특강/.test(t)) return '학원';
  if (/학교|시험|고사|수행|방과후|조회|체육대회|축제|소풍|수학여행|입학|졸업|개학|방학식|야영|동아리|학급|담임|반별|체험학습|교과|등교|하교|급식|자율학습/.test(t)) return '학교';
  return '집';
}

export const squash = (/** @type {string} */ t) => String(t || '').replace(/[·\s]/g, '');

/** Does a calendar title stand for this assessment (same kind of thing, same subject or title)? */
export function matchesAssessment(/** @type {string} */ title, /** @type {{ title: string, subject: string }} */ a) {
  if (!classify(title)) return false;
  const t = squash(title);
  if (t === squash(a.title)) return true;
  const subj = squash(a.subject);
  return Boolean(subj) && (t.includes(subj) || t.includes(subj.replace(/^생활/, '')));
}

/** Identifies one occurrence of a calendar event, to remember what was already copied in. */
export const eventKey = (/** @type {string} */ date, /** @type {string} */ title, /** @type {string} */ start) => `${date}|${String(title || '').trim()}|${start || ''}`;

/** Lessons in the class timetable that are really school activities (club, assembly, events) rather than subjects. */
const ACTIVITY = /동아리|창체|창의적\s*체험|자율활동|자치|진로활동|봉사활동|스포츠클럽|학생회|행사|축제|체육대회|특별활동|조회|종례|특강|재량|학교\s*스포츠/;

/**
 * Decide from the timetables (NEIS class timetable and 컴시간 together) which lessons are school activities on a day.
 * Periods with the same activity are joined ("동아리 · 6~7교시"). Activities the 학사일정 already lists by name are skipped.
 * @param {{ period: number, subject: string }[][]} sources lesson lists of the same day, one per timetable source
 * @param {string[]} existingTitles titles of the day's 학사일정
 * @returns {{ title: string, subject: string, periods: number[] }[]}
 */
export function timetableEvents(sources, existingTitles) {
  /** @type {Map<string, Set<number>>} */
  const found = new Map();
  for (const list of sources) {
    for (const l of list) {
      const subject = String(l.subject || '').trim();
      if (!subject || !ACTIVITY.test(subject)) continue;
      const periods = found.get(subject) ?? new Set();
      periods.add(l.period);
      found.set(subject, periods);
    }
  }
  const out = [];
  for (const [subject, set] of found) {
    const core = subject.replace(/\s+/g, '');
    if (existingTitles.some((t) => String(t).replace(/\s+/g, '').includes(core) || core.includes(String(t).replace(/\s+/g, '')))) continue;
    const periods = [...set].sort((a, b) => a - b);
    const label = periods.length === 1 ? `${periods[0]}교시` : `${periods[0]}~${periods[periods.length - 1]}교시`;
    out.push({ title: `${subject} · ${label}`, subject, periods });
  }
  return out;
}
