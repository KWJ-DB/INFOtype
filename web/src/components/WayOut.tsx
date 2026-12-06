import { SquareMap, isSquareSeat } from './SquareMap';
import { useEffect, useState, type ReactNode } from 'react';
import { SeatMap, hasSeatChart } from './SeatMap';
import { FloorMap, type Zone } from './FloorMap';

/**
 * 나가는 길, one step after another: out of 클래스룸1 from the seat, then through 그린램프 to where to go (출입구,
 * 스퀘어 …), then — when there is one — the way outside. Each step plays its own motion; the dots under it show where it
 * is and a tap goes to that step.
 */
export function WayOut({ seat, to, toLabel, outside }: { seat: string; to: Zone; toLabel: string; outside?: ReactNode }) {
  // where the student sits decides where the walk starts: 클래스룸1 (with its seat chart), 클래스룸2, 스퀘어
  const from: Zone = /^G/i.test(seat) ? 'square' : /^C\d/i.test(seat) ? 'cell' : 'desk';
  const steps = [
    ...(hasSeatChart(seat) ? [{ key: 'room', name: '클래스룸1', node: <SeatMap mine={seat} way="out" landscape tilt /> }] : isSquareSeat(seat) ? [{ key: 'room', name: '그린스퀘어', node: <SquareMap mine={seat} way="out" /> }] : []),
    { key: 'floor', name: '그린램프', node: <FloorMap from={from} to={to} label={toLabel} seat={seat || undefined} /> },
    ...(outside ? [{ key: 'out', name: '밖', node: outside }] : []),
  ];
  const [i, setI] = useState(0);
  useEffect(() => {
    if (i >= steps.length - 1) return;
    const t = window.setTimeout(() => setI((x) => x + 1), i === 0 ? 4600 : 5200);
    return () => window.clearTimeout(t);
  }, [i, steps.length]);
  return (
    <div className="wo">
      <div className="wo__view" key={steps[i].key}>{steps[i].node}</div>
      <div className="wo__steps" role="tablist">
        {steps.map((s, k) => (
          <button key={s.key} type="button" role="tab" aria-selected={k === i} className={`wo__step${k === i ? ' is-on' : ''}${k < i ? ' is-done' : ''}`} onClick={() => setI(k)}>
            <i /><span>{s.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
