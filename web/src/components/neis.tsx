import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Info, Stethoscope } from 'lucide-react';
import { get, patch } from '../lib/api';
import { useSession } from '../lib/session';
import { Dialog, Skeleton, useAction } from './ui';

export type SchoolStatus = { configured: boolean; hasKey: boolean; grade: string; class: string; schoolName: string };

export function useSchoolStatus() {
  return useQuery({ queryKey: ['school-status'], queryFn: () => get<SchoolStatus>('/api/school/status'), staleTime: 5 * 60_000 });
}

/** Explains what is missing for the NEIS class timetable to load, with a link to fix it. */
export function NeisNotice() {
  const { data } = useSchoolStatus();
  if (!data) return null;
  let text = '';
  let to = '/settings/school';
  if (!data.configured) text = '학교를 연결하면 우리 반 시간표가 나이스에서 자동으로 들어와요.';
  else if (!data.class) {
    text = '설정에서 내 반을 정하면 우리 반 시간표를 나이스에서 불러와요.';
    to = '/settings/preferences';
  } else if (!data.hasKey) text = '나이스 인증키가 없어서 시간표를 일부(최대 5교시)만 받아요. open.neis.go.kr에서 무료로 발급받아 학교 설정에 넣어 주세요.';
  if (!text) return null;
  return (
    <Link to={to} className="notice notice-warn">
      <Info />
      <span>{text}</span>
    </Link>
  );
}

type Check = {
  steps: { ok: boolean; label: string; detail: string }[];
  advice: string;
  sample: string[];
  classes: string[];
  suggestLevel: 'els' | 'mis' | 'his' | null;
  loaded: number;
};
const LEVEL_NAME = { els: '초등학교', mis: '중학교', his: '고등학교' } as const;

/** "Why isn't my timetable loading?" — asks NEIS step by step and explains the answer. */
export function NeisCheckButton({ className = 'btn btn-sm' }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        <Stethoscope /> 나이스 연결 확인
      </button>
      {open && <NeisCheckDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function NeisCheckDialog({ onClose }: { onClose: () => void }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['neis-check'], queryFn: () => get<Check>('/api/school/timetable/check'), gcTime: 0, staleTime: 0 });
  const { refresh } = useSession();
  const run = useAction();
  const qc = useQueryClient();
  return (
    <Dialog title="나이스 시간표 연결 확인" onClose={onClose} footer={<button className="btn" onClick={onClose}>닫기</button>}>
      <div className="stack">
        {isLoading ? (
          <>
            <Skeleton h={120} />
            <p className="small muted">나이스에 이번 주 시간표가 있는지 확인하는 중이에요…</p>
          </>
        ) : error ? (
          <div className="notice notice-warn"><CircleAlert /><span>{(error as Error).message}</span></div>
        ) : data && (
          <>
            <div className="stack-sm">
              {data.steps.map((s, i) => (
                <div key={i} className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
                  {s.ok ? <CircleCheck size={18} style={{ color: 'var(--free)', flex: 'none', marginTop: 2 }} /> : <CircleAlert size={18} style={{ color: 'var(--danger)', flex: 'none', marginTop: 2 }} />}
                  <div>
                    <strong>{s.label}</strong>
                    {s.detail && <div className="small muted">{s.detail}</div>}
                  </div>
                </div>
              ))}
            </div>
            {data.sample.length > 0 && (
              <div className="panel panel-pad small">
                <div className="muted" style={{ marginBottom: 4 }}>받은 시간표 일부</div>
                {data.sample.map((l) => <div key={l}>{l}</div>)}
              </div>
            )}
            <div className="notice"><Info /><span>{data.advice}</span></div>
            {data.suggestLevel && (
              <button
                className="btn btn-primary"
                onClick={async () => {
                  if (await run(() => patch('/api/settings', { schoolLevel: data.suggestLevel }), `학교 종류를 ${LEVEL_NAME[data.suggestLevel!]}로 바꿨어요.`)) {
                    await refresh();
                    await qc.invalidateQueries();
                    onClose();
                  }
                }}
              >
                학교 종류를 {LEVEL_NAME[data.suggestLevel]}로 바꾸기
              </button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
