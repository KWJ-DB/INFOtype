import { Armchair, DoorOpen, Sofa, Users } from 'lucide-react';

export type Where = { place: 'desk' | 'square' | 'other' | 'lounge' | 'out' | 'unknown'; room: string; seat: string; kind?: string; home?: string; homeZone?: string; homeRoom?: string; homeKind?: string; since: string | null; kiosk: string | null };

const WORD: Record<Where['place'], string> = { desk: '내 자리', square: '스퀘어', other: '다른 좌석', lounge: '라운지 또는 자리 비움', out: '독서실 밖', unknown: '' };

/** 그린램프 좌석과 키오스크로 본 지금 있는 곳 */
export function WherePill({ where }: { where?: Where | null }) {
  if (!where || where.place === 'unknown') return null;
  const Icon = where.place === 'desk' ? Armchair : where.place === 'square' || where.place === 'other' ? Users : where.place === 'lounge' ? Sofa : DoorOpen;
  // 클래스룸1 싱글석 C.S05 · 클래스룸2 셀석 C12 · 그린스퀘어 G03
  const seat = where.place === 'desk' ? [where.homeRoom, where.homeKind, where.home].filter(Boolean).join(' ') : [where.room, where.kind, where.seat].filter(Boolean).join(' ');
  if (where.place === 'desk' && !seat) return null;
  return (
    <div className={`where-pill is-${where.place}`}>
      <Icon size={16} aria-hidden />
      <b>{WORD[where.place]}</b>
      {seat && <span className="num">{seat}</span>}
    </div>
  );
}
