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

/**
 * 관리 교시, one line each (점심·저녁 between). The 독서실 in/out of a period: the first one shows, the rest as "+2";
 * a tap opens them all.
 */
export function PeriodList({ list, showReason = false }: { list: PeriodRow[]; showReason?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ul className="tm-periods">
      {withMeals(list.filter((p) => !p.error)).map((p) => {
        if (isMeal(p)) return <li key={`meal-${p.start}`} className="is-meal"><b>{p.meal}</b><span className="num">{p.start}<i className="tm-end">–{p.end}</i></span></li>;
        const moves = p.moves ?? [];
        const isOpen = open === p.n && moves.length > 1;
        const broke = p.status === 'free' && Boolean(p.left || p.came);
        const label = broke ? (p.left ? '자율 · 중간 퇴실' : '자율 · 중간 입실') : p.status === 'free' ? ((p.present ?? 0) > 0 ? `자율 ${p.present}분` : '자율') : p.status === 'missed' && p.left ? '중간 퇴실' : p.status === 'missed' && p.came ? '늦게 옴' : STAT[p.status];
        const reason = showReason && p.status === 'missed';
        return (
          <li key={p.n}
            className={`is-${p.status}${broke ? ' is-broke' : ''}${p.status === 'free' && (p.present ?? 0) > 0 ? ' has-present' : ''}${reason || isOpen ? ' has-reason' : ''}${moves.length > 1 ? ' is-tap' : ''}`}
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
    </ul>
  );
}
