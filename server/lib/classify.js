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
  // The College Scholastic Ability Test is a national exam, never a competition.\n  if (/대학수학능력시험|수능|국가시험/.test(t)) return '국가시험';\n  if (/대회|경진|올림피아드|콘테스트|공모전|챌린지|해커톤|경연|대전|예선|본선|결선|시상/.test(t)) return '대회';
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

const stripSection = (/** @type {string} */ name) => String(name || '').replace(/[\s()（）·.]/g, '').replace(/[A-Za-zⅠⅡⅢⅣⅤ0-9]+$/u, '');

/**
 * Is a 컴시간 lesson name (영어A, 기가B) the same subject as the NEIS name (영어, 기술가정)?
 * Sections are ignored, and an abbreviation counts when its letters appear in order in the longer name.
 */
export function sameSubject(/** @type {string} */ neisName, /** @type {string} */ comciName) {
  const a = stripSection(neisName);
  const b = stripSection(comciName);
  if (!a || !b) return false;
  if (a === b || a.startsWith(b) || b.startsWith(a)) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 2) return false;
  let i = 0;
  for (const ch of long) if (ch === short[i]) i++;
  return i === short.length;
}
