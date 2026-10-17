import { useState } from 'react';
import { GraduationCap, Presentation } from 'lucide-react';
import { patch } from '../lib/api';
import { useSession } from '../lib/session';
import { Dialog, useAction } from '../components/ui';
import type { Role } from '../lib/types';

/** One-time question that tunes wording, plan templates and gradebook defaults. */
export function Onboarding() {
  const { refresh } = useSession();
  const run = useAction();
  const [busy, setBusy] = useState(false);
  const choose = async (role: Role) => {
    setBusy(true);
    await run(() => patch('/api/settings', { role, defaultSchoolYear: role === 'student' ? 1 : 1 }));
    await refresh();
    setBusy(false);
  };
  const option = (role: Role, icon: React.ReactNode, title: string, body: string) => (
    <button className="card" onClick={() => choose(role)} disabled={busy} style={{ cursor: 'pointer' }}>
      <div className="row">
        {icon}
        <h3>{title}</h3>
      </div>
      <p className="muted small">{body}</p>
    </button>
  );
  return (
    <Dialog title="INFOtype을 어떻게 쓰실 건가요?" onClose={() => {}} dismissable={false}>
      <div className="stack">
        <p className="muted">메뉴 이름과 계획 템플릿, 성적표 기본값이 여기에 맞춰져요. 설정에서 언제든 바꿀 수 있어요.</p>
        <div className="grid-2">
          {option('teacher', <Presentation />, '가르쳐요', '수업 시간표, 평가 운영, 반별 성적 관리, 출제 일정 역산')}
          {option('student', <GraduationCap />, '배워요', '시간표, 수행평가 준비, 내 성적 계산, 시험공부 계획')}
        </div>
      </div>
    </Dialog>
  );
}
