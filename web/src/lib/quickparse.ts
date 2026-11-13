import { addDays } from './format';

const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const STEPS = [15, 30, 45, 60, 90, 120, 180, 240];
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

/** Reads a day and a length out of what was typed ("내일 수학 숙제 1시간") and leaves the rest as the title. */
export function parseQuick(text: string, today: string): { title: string; date?: string; minutes?: number } {
  let date: string | undefined; let minutes: number | undefined;
  const words = text.trim().split(/\s+/).filter(Boolean);
  const rest: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i].replace(/까지$/u, '');
    let m: RegExpMatchArray | null;
    if (!date && (w === '오늘' || w === '내일' || w === '모레')) { date = addDays(today, w === '오늘' ? 0 : w === '내일' ? 1 : 2); continue; }
    if (!date && (w === '다음주' || w === '이번주') && /^[일월화수목금토]요일$/u.test((words[i + 1] ?? '').replace(/까지$/u, ''))) {
      const idx = DAYS.indexOf(words[i + 1][0]);
      const monday = addDays(today, -((weekday(today) + 6) % 7));
      date = addDays(monday, (w === '다음주' ? 7 : 0) + ((idx + 6) % 7));
      i += 1; continue;
    }
    if (!date && (m = w.match(/^([일월화수목금토])요일$/u))) { const gap = (DAYS.indexOf(m[1]) - weekday(today) + 7) % 7 || 7; date = addDays(today, gap); continue; }
    if (!date && (m = w.match(/^(\d{1,2})\/(\d{1,2})$/))) {
      const mo = Number(m[1]); const da = Number(m[2]);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        const y = Number(today.slice(0, 4)); const mk = (yy: number) => `${yy}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
        date = mk(y) < today ? mk(y + 1) : mk(y); continue;
      }
    }
    if (minutes == null && (m = w.match(/^(\d{1,2})시간(?:(\d{1,2})분)?$/u))) {
      let n = Number(m[1]) * 60 + Number(m[2] ?? 0);
      const nx = words[i + 1]?.match(/^(\d{1,2})분$/u); if (!m[2] && nx) { n += Number(nx[1]); i += 1; }
      minutes = n; continue;
    }
    if (minutes == null && (m = w.match(/^(\d{1,3})분$/u))) { minutes = Number(m[1]); continue; }
    rest.push(words[i]);
  }
  if (minutes != null) minutes = STEPS.reduce((a, b) => (Math.abs(b - minutes!) <= Math.abs(a - minutes!) ? b : a));
  // Nothing but a day or a length was typed: that is the title, not an instruction.
  if (!rest.length) return { title: text.trim() };
  return { title: rest.join(' '), date, minutes };
}
