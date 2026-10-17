import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookX, Check, Layers, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { api, del, get, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { dday, shortDate, todayKST } from '../lib/format';
import type { FileItem, ReviewItem } from '../lib/types';
import { Dialog, Empty, Field, Segmented, Skeleton, useAction, useConfirm } from '../components/ui';

type Tab = 'today' | 'wrong' | 'card';
const REASONS = ['개념 부족', '계산 실수', '문제 잘못 읽음', '시간 부족', '찍음', '암기 부족'];
const imgUrl = (id: string) => `/api/files/${id}/content`;

function useReviews() {
  return useQuery({ queryKey: ['reviews'], queryFn: () => get<ReviewItem[]>('/api/reviews') });
}

export default function Review() {
  const { data, isLoading } = useReviews();
  const today = todayKST();
  const due = useMemo(() => (data ?? []).filter((r) => !r.mastered && r.next_review <= today), [data, today]);
  const [tab, setTab] = useState<Tab>('today');
  const [editing, setEditing] = useState<ReviewItem | { kind: 'wrong' | 'card' } | null>(null);
  const [bulk, setBulk] = useState(false);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>오답·암기</h1>
          <p>틀린 문제와 외울 것을 모아 두면 1·3·7·14·30일 간격으로 다시 보여 줘요.</p>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => setBulk(true)}><Layers /> 암기카드 여러 장</button>
          <button className="btn btn-primary" onClick={() => setEditing({ kind: 'wrong' })}><Plus /> 오답 추가</button>
        </div>
      </div>
      <Segmented<Tab> label="보기" value={tab} onChange={setTab} options={[
        { value: 'today', label: `오늘 복습 ${due.length}` },
        { value: 'wrong', label: `오답노트 ${(data ?? []).filter((r) => r.kind === 'wrong').length}` },
        { value: 'card', label: `암기카드 ${(data ?? []).filter((r) => r.kind === 'card').length}` },
      ]} />
      {isLoading ? <Skeleton h={300} /> : tab === 'today' ? (
        <ReviewSession items={due} onAdd={() => setEditing({ kind: 'wrong' })} />
      ) : (
        <ItemList items={(data ?? []).filter((r) => r.kind === tab)} kind={tab} onOpen={setEditing} onAdd={() => (tab === 'card' ? setBulk(true) : setEditing({ kind: 'wrong' }))} />
      )}
      {editing && <ItemDialog item={'id' in editing ? editing : null} kind={editing.kind} onClose={() => setEditing(null)} />}
      {bulk && <BulkCards onClose={() => setBulk(false)} />}
    </div>
  );
}

function ReviewSession({ items, onAdd }: { items: ReviewItem[]; onAdd: () => void }) {
  const qc = useQueryClient();
  const run = useAction();
  const [queue, setQueue] = useState(items);
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState({ ok: 0, again: 0 });
  useEffect(() => {
    setQueue(items);
    setIndex(0);
  }, [items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const item = queue[index];
  async function grade(remembered: boolean) {
    if (!item) return;
    const r = await run(() => post(`/api/reviews/${item.id}/grade`, { remembered }));
    if (!r) return;
    setDone((d) => (remembered ? { ...d, ok: d.ok + 1 } : { ...d, again: d.again + 1 }));
    setShown(false);
    setIndex((i) => i + 1);
    if (index + 1 >= queue.length) qc.invalidateQueries({ queryKey: ['reviews'] });
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!item || (e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.key === ' ') { e.preventDefault(); setShown(true); }
      if (shown && e.key === '1') grade(false);
      if (shown && e.key === '2') grade(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!queue.length) return <div className="panel"><Empty icon={<Check />} title="오늘 복습할 게 없어요" action={<button className="btn btn-sm" onClick={onAdd}>오답 추가</button>}>새로 넣은 문제는 내일부터 복습 목록에 올라와요.</Empty></div>;
  if (!item) return (
    <div className="panel"><Empty icon={<Check />} title="오늘 복습 끝!">알았어요 {done.ok}개 · 다시 볼 것 {done.again}개. 다시 볼 것은 내일 또 나와요.</Empty></div>
  );
  return (
    <div className="review-card panel">
      <div className="between small muted">
        <span>{index + 1} / {queue.length} · {item.kind === 'wrong' ? '오답' : '암기카드'}{item.subject ? ` · ${item.subject}` : ''}{item.unit ? ` · ${item.unit}` : ''}{item.deck ? ` · ${item.deck}` : ''}</span>
        <span>{item.review_count ? `${item.review_count}번째 복습` : '첫 복습'}</span>
      </div>
      <div className="review-front">
        {item.image_file_id && <img src={imgUrl(item.image_file_id)} alt="문제 사진" />}
        {item.front && <p className="pre">{item.front}</p>}
      </div>
      {shown ? (
        <div className="review-back stack-sm">
          {item.back && <div><div className="tiny muted">{item.kind === 'wrong' ? '정답·풀이' : '뒷면'}</div><p className="pre">{item.back}</p></div>}
          {item.my_answer && <div><div className="tiny muted">그때 내 답</div><p className="pre">{item.my_answer}</p></div>}
          {item.reason && <div><div className="tiny muted">틀린 이유</div><p>{item.reason}</p></div>}
        </div>
      ) : (
        <button className="btn btn-block" onClick={() => setShown(true)}>답 보기 <span className="faint tiny">(스페이스)</span></button>
      )}
      {shown && (
        <div className="grid-2">
          <button className="btn btn-lg btn-danger" onClick={() => grade(false)}><RotateCcw /> 다시 볼래요 <span className="faint tiny">1</span></button>
          <button className="btn btn-lg btn-primary" onClick={() => grade(true)}><Check /> 알았어요 <span className="tiny" style={{ opacity: 0.6 }}>2</span></button>
        </div>
      )}
    </div>
  );
}

function ItemList({ items, kind, onOpen, onAdd }: { items: ReviewItem[]; kind: 'wrong' | 'card'; onOpen: (r: ReviewItem) => void; onAdd: () => void }) {
  const [group, setGroup] = useState('전체');
  const keyOf = (r: ReviewItem) => (kind === 'card' ? r.deck || '기본' : r.subject || '기타');
  const groups = ['전체', ...new Set(items.map(keyOf))];
  const list = items.filter((r) => group === '전체' || keyOf(r) === group);
  if (!items.length) return <div className="panel"><Empty icon={<BookX />} title={kind === 'wrong' ? '오답노트가 비어 있어요' : '암기카드가 없어요'} action={<button className="btn btn-sm" onClick={onAdd}>{kind === 'wrong' ? '오답 추가' : '카드 만들기'}</button>}>{kind === 'wrong' ? '문제 사진을 찍어 올리고 틀린 이유를 적어 두세요.' : '엑셀이나 메모에서 ‘단어 ⇥ 뜻’ 목록을 붙여 넣으면 한 번에 만들어져요.'}</Empty></div>;
  return (
    <div className="stack">
      {groups.length > 2 && <Segmented label="묶음" value={group} onChange={setGroup} options={groups.map((g) => ({ value: g, label: g }))} />}
      <div className="cards">
        {list.map((r) => (
          <button key={r.id} className={`card ${r.mastered ? 'is-done' : ''}`} onClick={() => onOpen(r)}>
            <div className="between">
              <span className="badge">{keyOf(r)}{r.unit ? ` · ${r.unit}` : ''}</span>
              <span className="stage" aria-label={`복습 단계 ${r.stage}/5`}>{[0, 1, 2, 3, 4].map((i) => <i key={i} className={i < r.stage ? 'on' : ''} />)}</span>
            </div>
            {r.image_file_id && <img src={imgUrl(r.image_file_id)} alt="" className="review-thumb" loading="lazy" />}
            {r.front && <p className="desc" style={{ color: 'var(--ink)' }}>{r.front}</p>}
            {kind === 'card' && r.back && <p className="desc">{r.back}</p>}
            {r.reason && <span className="small muted">{r.reason}</span>}
            <div className="card-foot"><span>{r.mastered ? '외웠어요' : `다음 복습 ${shortDate(r.next_review)} · ${dday(r.next_review)}`}</span><span>{r.source}</span></div>
          </button>
        ))}
      </div>
    </div>
  );
}

function ItemDialog({ item, kind, onClose }: { item: ReviewItem | null; kind: 'wrong' | 'card'; onClose: () => void }) {
  const { settings } = useSession();
  const qc = useQueryClient();
  const run = useAction();
  const confirm = useConfirm();
  const [f, setF] = useState({
    subject: item?.subject ?? settings.subjects[0] ?? '',
    unit: item?.unit ?? '',
    deck: item?.deck ?? '',
    source: item?.source ?? '',
    front: item?.front ?? '',
    back: item?.back ?? '',
    my_answer: item?.my_answer ?? '',
    reason: item?.reason ?? '',
    image_file_id: item?.image_file_id ?? null as string | null,
  });
  const [uploading, setUploading] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['reviews'] });

  async function upload(file: File) {
    setUploading(true);
    const form = new FormData();
    form.append('files', file, file.name);
    form.append('kind', 'photo');
    const r = await run(() => api<{ files: FileItem[] }>('/api/files', { method: 'POST', body: form }));
    if (r) setF((x) => ({ ...x, image_file_id: r.files[0].id }));
    setUploading(false);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const body = { ...f, kind };
    if (await run(() => (item ? patch(`/api/reviews/${item.id}`, body) : post('/api/reviews', body)), '저장했어요.')) {
      await refresh();
      onClose();
    }
  }
  const toggleReason = (r: string) => setF((x) => {
    const parts = x.reason.split(',').map((p) => p.trim()).filter(Boolean);
    return { ...x, reason: (parts.includes(r) ? parts.filter((p) => p !== r) : [...parts, r]).join(', ') };
  });

  return (
    <Dialog title={item ? (kind === 'wrong' ? '오답' : '암기카드') : kind === 'wrong' ? '오답 추가' : '암기카드 추가'} size="wide" onClose={onClose} footer={
      <>
        {item && <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={async () => {
          if (!(await confirm({ title: '삭제할까요?', confirm: '삭제', danger: true }))) return;
          if (await run(() => del(`/api/reviews/${item.id}`), '삭제했어요.')) { await refresh(); onClose(); }
        }}><Trash2 /> 삭제</button>}
        {item && !item.mastered && <button type="button" className="btn" onClick={async () => { if (await run(() => patch(`/api/reviews/${item.id}`, { mastered: true }), '외운 것으로 표시했어요.')) { await refresh(); onClose(); } }}>외웠어요</button>}
        <button type="button" className="btn" onClick={onClose}>취소</button>
        <button className="btn btn-primary" form="review-form" disabled={uploading}>저장</button>
      </>
    }>
      <form id="review-form" className="stack" onSubmit={save}>
        {kind === 'wrong' ? (
          <>
            <div className="grid-3">
              <Field label="과목"><select className="select" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })}>{[...new Set([...settings.subjects, f.subject])].filter(Boolean).map((x) => <option key={x}>{x}</option>)}</select></Field>
              <Field label="단원"><input className="input" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} maxLength={80} placeholder="이차함수" /></Field>
              <Field label="출처"><input className="input" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} maxLength={200} placeholder="쎈 B 345번, 6월 모평" /></Field>
            </div>
            <Field label="문제 사진">
              <div className="row-wrap">
                {f.image_file_id && <img src={imgUrl(f.image_file_id)} alt="문제" className="review-thumb" style={{ maxWidth: 220 }} />}
                <label className="btn btn-sm">{uploading ? '올리는 중…' : f.image_file_id ? '사진 바꾸기' : '사진 찍기·고르기'}<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} /></label>
                {f.image_file_id && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setF({ ...f, image_file_id: null })}><X /> 사진 빼기</button>}
              </div>
            </Field>
            <Field label="문제 (사진이 있으면 생략 가능)"><textarea className="textarea" rows={3} value={f.front} onChange={(e) => setF({ ...f, front: e.target.value })} /></Field>
            <div className="grid-2">
              <Field label="내가 쓴 답"><textarea className="textarea" rows={2} value={f.my_answer} onChange={(e) => setF({ ...f, my_answer: e.target.value })} /></Field>
              <Field label="정답·풀이"><textarea className="textarea" rows={2} value={f.back} onChange={(e) => setF({ ...f, back: e.target.value })} /></Field>
            </div>
            <Field label="틀린 이유">
              <div className="row-wrap">{REASONS.map((r) => <button type="button" key={r} className={`badge ${f.reason.includes(r) ? 'g1' : 'badge-outline'}`} style={{ border: 0, cursor: 'pointer', height: 28 }} onClick={() => toggleReason(r)}>{r}</button>)}</div>
              <input className="input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="직접 적어도 돼요" />
            </Field>
          </>
        ) : (
          <>
            <Field label="묶음 (단어장 이름)"><input className="input" value={f.deck} onChange={(e) => setF({ ...f, deck: e.target.value })} placeholder="영단어 Day 3" /></Field>
            <div className="grid-2">
              <Field label="앞면"><textarea className="textarea" rows={3} value={f.front} onChange={(e) => setF({ ...f, front: e.target.value })} required /></Field>
              <Field label="뒷면"><textarea className="textarea" rows={3} value={f.back} onChange={(e) => setF({ ...f, back: e.target.value })} /></Field>
            </div>
          </>
        )}
      </form>
    </Dialog>
  );
}

export function parseCards(text: string) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [front, ...rest] = l.split(/\t| - | : |\s{2,}/);
      return { front: front.trim(), back: rest.join(' ').trim() };
    })
    .filter((c) => c.front);
}

function BulkCards({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const run = useAction();
  const [deck, setDeck] = useState('');
  const [text, setText] = useState('');
  const cards = parseCards(text);
  return (
    <Dialog title="암기카드 여러 장 만들기" onClose={onClose} footer={<><button className="btn" onClick={onClose}>취소</button><button className="btn btn-primary" disabled={!cards.length} onClick={async () => {
      if (await run(() => post('/api/reviews', { items: cards.map((c) => ({ ...c, kind: 'card', deck })) }), `${cards.length}장을 만들었어요.`)) { qc.invalidateQueries({ queryKey: ['reviews'] }); onClose(); }
    }}>{cards.length ? `${cards.length}장 만들기` : '만들기'}</button></>}>
      <div className="stack">
        <Field label="묶음 이름"><input className="input" value={deck} onChange={(e) => setDeck(e.target.value)} placeholder="영단어 Day 3" /></Field>
        <Field label="한 줄에 한 장" hint="‘앞면 ⇥ 뒷면’ 또는 ‘앞면 - 뒷면’. 엑셀 두 칸을 복사해 붙여 넣어도 돼요.">
          <textarea className="textarea" rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={'abundant\t풍부한\nscarce\t부족한\nmitochondria - 세포 호흡 소기관'} />
        </Field>
        {cards.length > 0 && <p className="small muted">미리보기: {cards.slice(0, 3).map((c) => `${c.front} → ${c.back || '(뒷면 없음)'}`).join(', ')}{cards.length > 3 ? ` 외 ${cards.length - 3}장` : ''}</p>}
      </div>
    </Dialog>
  );
}
