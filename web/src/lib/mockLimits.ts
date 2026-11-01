/** 실제 시험 시간: 모의고사는 정해진 시간 안에 풀어요. */
export const MOCK_LIMITS: Record<string, number> = { 국어: 80, 수학: 100, 영어: 70, 한국사: 30 };
export const mockLimit = (subject: string) => MOCK_LIMITS[subject] ?? 30;
