import { useState } from 'react';
import { isMeal, withMeals } from '../lib/meals';

export type Move = { kind: 'in' | 'out' | 'outing' | 'back'; at: string; minutes?: number };
export type PeriodRow = {
  n: number; no?: number; start: string; end: string; status: 'done' | 'missed' | 'pending' | 'school' | 'away' | 'upcoming' | 'now' | 'free';
  present?: number; moves?: Move[]; left?: string; came?: string; reason?: string; error?: string; duty?: boolean; seat?: string; lounge?: string; sat?: boolean; track?: { from: string; to: string; what: string }[];
};
const STAT: Record<PeriodRow['status'], string> = { done: '착석', missed: '부재 · 벌점', pending: '확인 중', school: '학교', away: '일정', upcoming: '예정', now: '지금', free: '부재' };


const TONE: Record<PeriodRow['status'], string> = { done: 'ok', missed: 'x', pending: 'wait', school: 'off', away: 'off', upcoming: 'next', now: 'now', free: 'free' };

/**
 * 관리 교시: a strip of all the periods (one cell each, coloured by how it went), and under it only the ones worth
 * reading — missed ones with their reason, the one now, and any with 독서실 in/out. 전체 opens every line.
 */
export function PeriodList({ list, showReason = false }: { list: PeriodRow[]; showReason?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const rows = list.filter((p) => !p.error);
  // past midnight (before 4) the day is still the one before: its 교시 are all past, not 예정
  const nowHm = (() => { const d = new Date(); const h = d.getHours() < 4 ? d.getHours() + 24 : d.getHours(); return `${String(h).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; })();
  const worth = (p: PeriodRow) => p.status === 'missed' || p.status === 'now' || p.duty !== false;
  const shown = all ? rows : rows.filter(worth);
  const done = rows.filter((p) => p.status === 'done').length;
  const counted = rows.filter((p) => p.status === 'done' || p.status === 'missed').length;
  return (
    <div className="tm-wrap">
      <div className="tm-strip" role="list" style={{ ['--n' as string]: rows.length }}>
        {rows.map((p, i) => (
          <button type="button" role="listitem" key={p.n} className={`tm-cell is-${p.lounge && (p.present ?? 0) > 0 ? 'spot' : p.status === 'free' ? (p.start > nowHm ? 'next' : (p.present ?? 0) > 0 && p.sat !== false ? 'ok' : 'off') : TONE[p.status]}${p.duty === false ? '' : ' is-duty'}`} style={{ ['--i' as string]: i }}
            onClick={() => { setAll(true); setOpen(p.n); }} aria-label={`${p.no ?? p.n}교시 ${STAT[p.status]}`}>
            <i /><span className="num">{p.no ?? p.n}</span>
          </button>
        ))}
      </div>
      <div className="tm-sum">
        <span>의무 <b className="num">{done}</b>/{counted || rows.filter((p) => p.duty !== false).length} 착석</span>
        <button type="button" className="tm-all" onClick={() => setAll((a) => !a)} aria-expanded={all}>{all ? '접기' : '전체'}</button>
      </div>
      {shown.length > 0 && <ul className="tm-periods">
        {(all ? withMeals(shown) : shown).map((p) => {
          if (isMeal(p)) return <li key={`meal-${p.start}`} className="is-meal"><b>{p.meal}</b><span className="num">{p.start}<i className="tm-end">–{p.end}</i></span></li>;
          // 착석: 그린램프 seat and the kiosk face, the whole 교시 (±5 min); otherwise where 그린램프 had the student, or 부재
          const satText = p.sat === false ? (p.lounge || '부재') : p.lounge || (p.seat ? `${p.seat} 착석` : '착석');
          const sat = satText;
          const label = p.status === 'done' ? sat : p.status === 'free' ? (p.start > nowHm ? '예정' : (p.present ?? 0) > 0 ? sat : '부재') : p.status === 'missed' && p.left ? '중간 퇴실' : p.status === 'missed' && p.came ? '늦게 옴' : STAT[p.status];
          const reason = showReason && p.status === 'missed';
          return (
            <li key={p.n} onClick={() => setOpen(open === p.n ? null : p.n)}
              className={`is-${p.status}${p.lounge && (p.present ?? 0) > 0 ? ' has-spot' : p.status === 'free' && (p.present ?? 0) > 0 && p.sat !== false ? ' has-present' : ''}${reason ? ' has-reason' : ''}${open === p.n ? ' is-picked' : ''}`}>
              <b>{p.no ?? p.n}교시</b>
              <i className={`tm-duty${p.duty === false ? ' is-free' : ''}`}>{p.duty === false ? '자율' : '의무'}</i>
              <span className="num">{p.start}<i className="tm-end">–{p.end}</i></span>
              <em>{label}</em>
              {open === p.n && (p.track?.length ?? 0) > 0 && (
                <ol className="tm-track">
                  {p.track!.map((t) => <li key={t.from} className={t.what === '부재' ? 'is-off' : t.what.endsWith('착석') ? 'is-on' : 'is-spot'}><span className="num">{t.from}–{t.to}</span><b>{t.what}</b></li>)}
                </ol>
              )}
              {reason && <p className={`tm-reason${p.reason ? '' : ' is-none'}`}>{p.reason ? <>사유 · {p.reason}</> : '사유 아직 없음'}</p>}
            </li>
          );
        })}
      </ul>}
    </div>
  );
}
