/**
 * 성공 모션: 버튼 글자가 사라지며 둥근 링이 돌고(저장 중), 링이 체크로 바뀌어요(저장됨, 약 420ms).
 * Put inside a button and pass the state; the button keeps its size, so nothing around it jumps.
 */
export type MorphState = 'idle' | 'loading' | 'done';
export function MorphLabel({ state, children }: { state: MorphState; children: React.ReactNode }) {
  return (
    <span className={`morph is-${state}`}>
      <span className="morph__text">{children}</span>
      <svg className="morph__ico" viewBox="0 0 24 24" aria-hidden>
        <circle className="morph__ring" cx="12" cy="12" r="9" />
        <path className="morph__check" d="M7.5 12.5l3 3 6-6.5" />
      </svg>
      {state !== 'idle' && <span className="sr-only" role="status">{state === 'loading' ? '저장하는 중' : '저장했어요'}</span>}
    </span>
  );
}
