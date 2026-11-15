/** 실제 시험 시간: 모의고사는 정해진 시간 안에 풀어요. 오답 노트는 문항당 시간으로 정해요. */
export const MOCK_LIMITS: Record<string, number> = { 국어: 80, 수학: 100, 영어: 70, 한국사: 30 };
const PER_QUESTION: Record<string, number> = { 국어: 2, 수학: 3.5, 영어: 1.5 };
export const mockLimit = (subject: string, exam?: { title?: string; answer_key?: number[]; time_limit_minutes?: number | null }) => {
  if (exam?.time_limit_minutes) return exam.time_limit_minutes;
  if (exam?.title?.startsWith('오답 노트')) {
    const n = (exam.answer_key ?? []).filter((a) => a).length || 1;
    return Math.max(5, Math.ceil(n * (PER_QUESTION[subject] ?? 1.5)));
  }
  return MOCK_LIMITS[subject] ?? 30;
};
