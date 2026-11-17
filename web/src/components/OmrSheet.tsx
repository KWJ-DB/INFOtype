import { useEffect, useState, type ReactNode } from 'react';
import { qrSvg } from '../lib/qrSvg';

/** Real-exam answer card (가로, 과목별 색·배치) printed from the mock exam page. */
type Kind = '국어' | '수학' | '영어' | '한국사' | '탐구';
const COLOR: Record<Kind, string> = { 국어: '#1fa05a', 수학: '#e0267c', 영어: '#169fd2', 한국사: '#7b3fa3', 탐구: '#2c3e9e' };
const PERIOD: Record<Kind, [number, string]> = { 국어: [1, '국어영역'], 수학: [2, '수학영역'], 영어: [3, '영어영역'], 한국사: [4, '한국사영역'], 탐구: [4, '탐구영역'] };
export const omrKind = (subject: string): Kind => (['국어', '수학', '영어', '한국사'].includes(subject) ? (subject as Kind) : '탐구');

const D = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const Opt = ({ n, k }: { n: number; k: string }) => <i className="ob" data-k={k} data-v={n}>{n}</i>;
function Rows({ from, to, sec = 0 }: { from: number; to: number; sec?: number }) {
  return <>{Array.from({ length: to - from + 1 }, (_, k) => { const q = from + k; return <div key={q} className={`oq${q % 5 === 0 ? ' five' : ''}`}><b>{q}</b>{[1, 2, 3, 4, 5].map((v) => <Opt key={v} n={v} k={`${sec}:${q}`} />)}</div>; })}</>;
}
const Box = ({ title, children, cls = '' }: { title: string; children: ReactNode; cls?: string }) => <section className={`obox ${cls}`}><h4>{title}</h4><div className="obody">{children}</div></section>;
/** Two-column header line (문번 / 답 란). */
const Head = () => <div className="ohead"><span>문번</span><span>답 란</span></div>;
function Short({ q }: { q: number }) {
  return <div className="osh"><h5>{q}번</h5><div className="osh-u"><span>백</span><span>십</span><span>일</span></div><div className="osh-g">{[0, 1, 2].map((c) => <div key={c}>{D.map((d) => <i key={d} className="ob" data-k={`0:${q}:${c}`} data-v={d}>{d}</i>)}</div>)}</div></div>;
}

/** 성명 marked as Hangul: for each of three letters, 초성 / 중성 / 종성 columns (종성 left blank when there is none). */
export const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'.split('');
export const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'.split('');
export const JONG = 'ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ'.split('');
function NameGrid() {
  const col = (s: number, part: string, list: string[], from: number) => <div className="on-col">{list.map((j, i) => <i key={i} className="ob" data-k={`n:${s}:${part}`} data-v={i + from}>{j}</i>)}</div>;
  return (
    <section className="obox on-name"><h4>성 명</h4>
      <div className="on-boxes">{[0, 1, 2].map((s) => <span key={s} />)}</div>
      <div className="on-grid">{[0, 1, 2].map((s) => <div key={s} className="on-letter">{col(s, 'c', CHO, 0)}{col(s, 'v', JUNG, 0)}{col(s, 'f', JONG, 1)}</div>)}</div>
    </section>
  );
}

/** A QR label printed on the sheet: scanning it starts the sitting for this paper. */
export type OmrLabel = { url: string; code: string; title: string };
function LabelQr({ value }: { value: string }) {
  const [svg, setSvg] = useState('');
  useEffect(() => { let on = true; void qrSvg(value, 1).then((x) => { if (on) setSvg(x); }).catch(() => undefined); return () => { on = false; }; }, [value]);
  return <span className="om-qr" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function OmrSheet({ subject, year, month, grade, qr, measure, show, book }: { subject: string; year: number; month: number; grade: number; qr?: OmrLabel; measure?: boolean; show?: boolean; book?: string }) {
  // A book's sheet is the 수능 영어영역 card (blue, 1–20 / 21–40 / 41–45), with 회차 for 수험번호 and the name marked.
  const kind: Kind = book !== undefined ? '영어' : omrKind(subject);
  const [period, label] = PERIOD[kind];
  const csat = grade === 3 && month === 11;
  const gy = month >= 6 && grade === 3 && month !== 7 && month !== 10 && month !== 4 ? year + 1 : year;
  const title = book !== undefined ? `${book || '문제집'} 답안지` : csat ? `${gy}학년도 대학수학능력시험 답안지` : month ? `${year}학년도 ${month}월 고${grade} 학력평가 답안지` : qr?.title?.startsWith('오답 노트') ? `${year} 오답 노트 답안지` : `${year}년 고${grade} 연습 답안지`;
  return (
    <div className={`omr-sheet${measure ? ' measure' : ''}${show ? ' show' : ''}${book !== undefined ? ' book' : ''}`} style={{ ['--oc' as string]: COLOR[kind] }}>
      <i className="om-reg tl" /><i className="om-reg tr" /><i className="om-reg bl" /><i className="om-reg br" />
      <div className="om-marks top">{Array.from({ length: 22 }, (_, i) => <u key={i} style={{ width: `${[3, 6, 3, 9, 3, 6][i % 6]}mm` }} />)}</div>
      <div className="om-left">
        <p className="om-title">{title}</p>
        {book !== undefined
          ? <div className="om-period"><strong>모 의 평 가</strong></div>
          : <div className="om-period"><b>{period}</b><span>교시</span><strong>{label.split('').join(' ')}</strong></div>}
        {<div className="om-line"><h4>결시자 확인 <small>(수험생은 표기하지 말 것)</small></h4><div className="om-line-b"><p>검은색 컴퓨터용 사인펜을 사용하여 수험번호란과 옆란을 표기</p><i className="ob">0</i></div></div>}
        {book !== undefined && <p className="om-hand-note">※ 필적 확인란에 본인의 이름을 정자로 기재하여야 합니다.</p>}
        {<div className="om-hand"><h4>필 적<br />확인란</h4><div /></div>}
        {book !== undefined ? (
          <div className="om-idrow">
            <div className="om-id">
              <div className="om-name"><h4>성 명</h4><div /></div>
              <h4 className="om-no">회 차</h4>
              <div className="om-boxes rounds">{[0, 1].map((i) => <span key={i} />)}</div>
              <div className="om-digits rounds">{[0, 1].map((c) => <div key={c}>{D.map((d) => <i key={d} className="ob" data-k={`r:${c}`} data-v={d}>{d}</i>)}</div>)}</div>
            </div>
            {qr && <div className="om-label side"><LabelQr value={qr.url} /><b>{qr.code}</b></div>}
          </div>
        ) : <div className="om-id">
          {book === undefined && <div className="om-name"><h4>성 명</h4><div /></div>}
          <h4 className="om-no">수 험 번 호</h4>
          <div className="om-boxes">{Array.from({ length: 8 }, (_, i) => <span key={i} />)}</div>
          <div className="om-digits">{Array.from({ length: 8 }, (_, c) => <div key={c}>{D.map((d) => <i key={d} className="ob">{d}</i>)}</div>)}</div>
        </div>}
        {book !== undefined ? null : <div className="om-row2">
        {kind !== '탐구' ? (
          <div className="om-type"><h4>문 형</h4><p>홀수형 <i className="ob">0</i></p><p>짝수형 <i className="ob">0</i></p></div>
        ) : (
          <div className="om-type om-note"><p>탐구 영역은 문형(홀수형/짝수형) 구분 없음</p><p>수험표에 부착된 스티커의 선택과목 순서대로 답란에 표기</p></div>
        )}
        {qr && <div className="om-label"><LabelQr value={qr.url} /><b>{qr.code}</b></div>}
        </div>}
        {<div className="om-proctor"><h4>감독관<br />확 인</h4><p>서 명<br />또는<br />날 인</p><span>본인 여부, 수험번호 및 문형의 표기가 정확한지 확인, 옆란에 서명 또는 날인</span></div>}
      </div>
      <div className="om-right">
        {<p className="om-rule">※ 답안지 작성(표기)은 <u>반드시 검은색 컴퓨터용 사인펜만을 사용</u>하고, 연필 또는 샤프 등의 필기구를 절대 사용하지 마십시오.{book !== undefined && <><br />※ 회차는 십의 자리와 일의 자리를 모두 표기하고(예: 3회 → 0, 3), 성명은 한 글자씩 초성·중성·종성을 표기하십시오.</>}</p>}
        <div className={`om-area k-${kind}`}>
          {kind === '국어' && <>
            <Box title="공 통 과 목" cls="wide"><div className="ocols"><div><Head /><Rows from={1} to={20} /></div><div><Head /><Rows from={21} to={34} /></div></div></Box>
            <Box title="선 택 과 목" cls="narrow"><Head /><Rows from={35} to={45} /></Box>
          </>}
          {book !== undefined && <div className="ocols-book">
            {[[1, 20], [21, 40], [41, 45]].map(([a, b]) => <section key={a} className="obox col"><div className="obody"><Head /><Rows from={a} to={b} />{b === 45 && <div className="ofill" />}</div></section>)}
            <NameGrid />
          </div>}
          {book === undefined && kind === '영어' && <div className="ocols3">{[[1, 20], [21, 40], [41, 45]].map(([a, b]) => <Box key={a} title="답  란" cls="plain"><Head /><Rows from={a} to={b} /></Box>)}</div>}
          {kind === '한국사' && <>
            <Box title="답  란" cls="narrow"><Head /><Rows from={1} to={20} /></Box>
            <div className="om-memo"><p>※ 한국사 영역에 응시하지 않으면 수능 응시 자체가 무효 처리되고, 성적 전체가 제공되지 않습니다.</p></div>
          </>}
          {kind === '탐구' && <>
            <Box title="제 1 선 택" cls="narrow"><Head /><Rows from={1} to={20} /></Box>
            <div className="om-memo"><h4>〈 유 의 사 항 〉</h4><ol><li>탐구 영역 시간별(30분)로 해당 선택과목이 아닌 본인의 다른 선택과목 문제지를 보거나 동시에 본인이 선택한 2과목의 문제지를 보는 것은 부정행위로 해당 시험이 무효 처리됩니다.</li><li>탐구 영역 시간별(30분) 종료되었음이 알려진 후에도 계속해서 종료된 과목의 답안을 작성하거나 수정하는 것은 부정행위로 해당 시험이 무효 처리됩니다.</li><li>탐구 영역 선택과목 수에 관계없이 제1선택 과목부터 수험표에 표기된 순서대로 답안지에 표기해야 합니다.</li></ol></div>
            <Box title="제 2 선 택" cls="narrow"><Head /><Rows from={1} to={20} sec={1} /></Box>
          </>}
          {kind === '수학' && <div className="om-math">
            <Box title="공 통 과 목" cls="m-common"><div className="ocols"><div><Head /><Rows from={1} to={10} /></div><div><Head /><Rows from={11} to={15} /></div></div></Box>
            <div className="om-howto"><h4>※ 단답형 답란 표기방법</h4><ul><li>십진법에 의하되, 반드시 자리에 맞추어 표기</li><li>정답이 한 자리인 경우 십의 자리에 ⓪을 표기하거나, 일의 자리에만 표기</li></ul><p>예) 정답 100 → 백의 자리 ①, 십의 자리 ⓪, 일의 자리 ⓪</p></div>
            <div className="om-shorts a">{[16, 17].map((q) => <Short key={q} q={q} />)}</div>
            <div className="om-shorts b">{[18, 19, 20, 21, 22].map((q) => <Short key={q} q={q} />)}</div>
            <div className="om-m2"><Box title="선 택 과 목" cls="m-sel"><Head /><Rows from={23} to={28} /></Box>
            <div className="om-shorts c">{[29, 30].map((q) => <Short key={q} q={q} />)}</div></div>
          </div>}
        </div>
        <p className="om-foot">{book !== undefined && qr ? `INFOtype · ${qr.code}` : 'INFOtype · 연습용 답안지'}</p>
      </div>
    </div>
  );
}
