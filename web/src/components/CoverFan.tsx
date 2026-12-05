/**
 * 챙길 책, as their covers: each one turns in from the side in a slow fan, with where it is kept under it (책상, 사물함,
 * 집 …). A packed one steps back with a tick. A book without a cover image gets a plain spine-colored one with its name.
 */
export type CoverBook = { name: string; cover?: string; location?: string; packed?: boolean; subject?: string };
const TINT: Record<string, string> = { 국어: '#3b6f5c', 수학: '#1d4033', 영어: '#b98d4a', 과학: '#2f6e57', 사회: '#6f7c76', 정보: '#59c6a2' };

const placeOf = (l = '') => {
  const t = l.trim();
  if (/사물함|락커|locker/i.test(t)) return '사물함';
  if (!t || /책상|자리|개인석|싱글석|클래스룸|고정석|독서실/.test(t)) return '책상';
  return t;
};

export function CoverFan({ books }: { books: CoverBook[] }) {
  const list = books.slice(0, 7);
  if (!list.length) return null;
  const mid = (list.length - 1) / 2;
  return (
    <div className="cf" role="list" aria-label="챙길 책">
      {list.map((b, i) => (
        <div key={`${b.name}-${i}`} role="listitem" className={`cf__item${b.packed ? ' is-packed' : ''}`}
          style={{ ['--i' as string]: i, ['--r' as string]: `${(i - mid) * 5}deg`, ['--y' as string]: `${Math.abs(i - mid) * 6}px` }}>
          <div className="cf__book">
            {b.cover ? <img src={b.cover} alt="" loading="lazy" /> : (
              <div className="cf__plain" style={{ ['--c' as string]: TINT[b.subject ?? ''] ?? '#1d4033' }}><b>{b.name}</b></div>
            )}
            {b.packed && <i className="cf__tick" aria-label="챙김" />}
          </div>
          <span className="cf__name">{b.name}</span>
          <span className={`cf__place is-${placeOf(b.location) === '사물함' ? 'locker' : placeOf(b.location) === '책상' ? 'desk' : 'other'}`}>{placeOf(b.location)}</span>
        </div>
      ))}
    </div>
  );
}
