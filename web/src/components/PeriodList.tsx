import { useState } from 'react';
import { LogIn, LogOut } from 'lucide-react';
import { isMeal, withMeals } from '../lib/meals';

export type Move = { kind: 'in' | 'out' | 'outing' | 'back'; at: string; minutes?: number };
export type PeriodRow = {
  n: number; no?: number; start: string; end: string; status: 'done' | 'missed' | 'pending' | 'school' | 'away' | 'upcoming' | 'now' | 'free';
  present?: number; moves?: Move[]; left?: string; came?: string; reason?: string; error?: string;
};
const STAT: Record<PeriodRow['status'], string> = { done: '독서실 있음', missed: '독서실 없음', pending: '확인 중', school: '학교', away: '일정', upcoming: '예정', now: '지금', free: '자율' };
const MOVE = { in: '입실', out: '퇴실', outing: '외출', back: '복귀' } as const;

function Pill({ x }: { x: Move }) {
  return (
    <i className={`tm-move is-${x.kind}`}>
      {x.kind === 'in' || x.kind === 'back' ? <LogIn size={12} strokeWidth={2.6} /> : <LogOut size={12} strokeWidth={2.6} />}
      <b>{MOVE[x.kind]}</b><span className="num">{x.at}{x.kind === 'outing' && x.minutes ? ` · ${x.minutes}분` : ''}</span>
    </i>
  );
}

const TONE: Record<PeriodRow['status'], string> = { done: 'ok', missed: 'x', pending: 'wait', school: 'off', away: 'off', upcoming: 'next', now: 'now', free: 'free' };

/**
 * 관리 교시: a strip of all the periods (one cell each, coloured by how it went), and under it only the ones worth
 * reading — missed ones with their reason, the one now, and any with 독서실 in/out. 전체 opens every line.
 */
export function PeriodList({ list, showReason = false }: { list: PeriodRow[]; showReason?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const rows = list.filter((p) => !p.error);
  const worth = (p: PeriodRow) => p.status === 'missed' || p.status === 'now' || (p.moves?.length ?? 0) > 0 || (p.status === 'free' && Boolean(p.left || p.came));
  const shown = all ? rows : rows.filter(worth);
  const done = rows.filter((p) => p.status === 'done').length;
  const counted = rows.filter((p) => p.status === 'done' || p.status === 'missed').length;
  return (
    <div className="tm-wrap">
      <div className="tm-strip" role="list" style={{ ['--n' as string]: rows.length }}>
        {rows.map((p, i) => (
          <button type="button" role="listitem" key={p.n} className={`tm-cell is-${TONE[p.status]}`} style={{ ['--i' as string]: i }}
            onClick={() => { setAll(true); setOpen(p.n); }} aria-label={`${p.no ?? p.n}교시 ${STAT[p.status]}`}>
            <i /><span className="num">{p.no ?? p.n}</span>
          </button>
        ))}
      </div>
      <div className="tm-sum">
        <span><b className="num">{done}</b>/{counted || rows.length} 있음</span>
        <button type="button" className="tm-all" onClick={() => setAll((a) => !a)} aria-expanded={all}>{all ? '접기' : '전체'}</button>
      </div>
      {shown.length > 0 && <ul className="tm-periods">
        {(all ? withMeals(shown) : shown).map((p) => {
          if (isMeal(p)) return <li key={`meal-${p.start}`} className="is-meal"><b>{p.meal}</b><span className="num">{p.start}<i className="tm-end">–{p.end}</i></span></li>;
          const moves = p.moves ?? [];
          const isOpen = open === p.n && moves.length > 1;
          const broke = p.status === 'free' && Boolean(p.left || p.came);
          const label = broke ? (p.left ? '자율 · 중간 퇴실' : '자율 · 중간 입실') : p.status === 'free' ? ((p.present ?? 0) > 0 ? `자율 ${p.present}분` : '자율') : p.status === 'missed' && p.left ? '중간 퇴실' : p.status === 'missed' && p.came ? '늦게 옴' : STAT[p.status];
          const reason = showReason && p.status === 'missed';
          return (
            <li key={p.n}
              className={`is-${p.status}${broke ? ' is-broke' : ''}${p.status === 'free' && (p.present ?? 0) > 0 ? ' has-present' : ''}${reason || isOpen ? ' has-reason' : ''}${moves.length > 1 ? ' is-tap' : ''}${open === p.n ? ' is-picked' : ''}`}
              onClick={moves.length > 1 ? () => setOpen((o) => (o === p.n ? null : p.n)) : undefined}
              aria-expanded={moves.length > 1 ? isOpen : undefined}>
              <b>{p.no ?? p.n}교시</b>
              <span className="num">{p.start}<i className="tm-end">–{p.end}</i></span>
              <em>{label}</em>
              {moves[0] && !isOpen && <Pill x={moves[0]} />}
              {moves.length > 1 && !isOpen && <i className="tm-more num">+{moves.length - 1}</i>}
              {isOpen && <div className="tm-moves">{moves.map((x, i) => <Pill key={i} x={x} />)}</div>}
              {reason && <p className={`tm-reason${p.reason ? '' : ' is-none'}`}>{p.reason ? <>사유 · {p.reason}</> : '사유 아직 없음'}</p>}
            </li>
          );
        })}
      </ul>}
    </div>
  );
}
