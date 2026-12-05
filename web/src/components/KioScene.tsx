/**
 * The kiosk's backdrop: a 독서실 room in 3D — rows of desks with their green partitions on a tilted floor, the camera
 * drifting slowly over them. Decoration only, kept dim behind the clock.
 */
const ROWS = 4, COLS = 6;

export function KioScene({ dim = false }: { dim?: boolean }) {
  return (
    <div className={`kio-scene${dim ? ' is-dim' : ''}`} aria-hidden>
      <div className="kio-scene__cam">
        <div className="kio-scene__floor">
          {Array.from({ length: ROWS * COLS }, (_, i) => (
            <div key={i} className="kio-desk" style={{ ['--r' as string]: Math.floor(i / COLS), ['--c' as string]: i % COLS }}>
              <i className="kio-desk__top" />
              <i className="kio-desk__wall" />
              <i className="kio-desk__side" />
              <i className="kio-desk__lamp" />
            </div>
          ))}
        </div>
      </div>
      <div className="kio-scene__glow" />
    </div>
  );
}
