import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Bold, Code, FileText, GripVertical, Highlighter, Italic, Link2, Plus, Palette, RemoveFormatting, Strikethrough, Lightbulb } from 'lucide-react';
import { Menu } from './ui';
import { bytes } from '../lib/format';
import { Link } from 'react-router-dom';
import { Rich, hasMarks, stripMarks } from './inline';
import { Bookmark, LinkBlockEditor, VideoEmbed, isUrl, youtube } from './media';
import type { BlockColor, BlockSize, BlockType, FileItem, PageBlock } from '../lib/types';
import { PageIcon } from './PageIcon';

/** Block kinds in the "/" menu. `find` holds extra words to match while typing. */
export const BLOCK_KINDS: { type: BlockType; label: string; hint: string; find: string }[] = [
  { type: 'text', label: '텍스트', hint: '그냥 글쓰기', find: 'text 글' },
  { type: 'h1', label: '제목 1', hint: '# 입력 후 띄어쓰기', find: 'h1 heading 큰' },
  { type: 'h2', label: '제목 2', hint: '## 입력 후 띄어쓰기', find: 'h2 heading' },
  { type: 'h3', label: '제목 3', hint: '### 입력 후 띄어쓰기', find: 'h3 heading' },
  { type: 'todo', label: '할 일 목록', hint: '[] 입력 후 띄어쓰기', find: 'todo 체크 할일 checkbox' },
  { type: 'bullet', label: '글머리 기호', hint: '- 입력 후 띄어쓰기', find: 'bullet list 목록' },
  { type: 'number', label: '번호 목록', hint: '1. 입력 후 띄어쓰기', find: 'number list 목록' },
  { type: 'quote', label: '인용', hint: '> 입력 후 띄어쓰기', find: 'quote' },
  { type: 'callout', label: '콜아웃', hint: '눈에 띄는 상자', find: 'callout 강조 메모' },
  { type: 'code', label: '코드', hint: '``` 입력', find: 'code' },
  { type: 'divider', label: '구분선', hint: '--- 입력 후 Enter', find: 'divider line' },
  { type: 'file', label: '파일', hint: '올린 파일로 바로가기', find: 'file 첨부 링크 바로가기 파일' },
  { type: 'video', label: '영상', hint: '유튜브 링크를 페이지에서 바로 재생', find: 'video youtube 유튜브 영상 동영상 강의 수업' },
  { type: 'bookmark', label: '북마크', hint: '링크를 카드로', find: 'bookmark link url 링크 북마크 웹' },
  { type: 'page', label: '페이지 링크', hint: '다른 프로젝트 페이지로 이동', find: 'page link 페이지 프로젝트 링크 이동' },
  { type: 'summary', label: '프로젝트 현황', hint: '상태·진행률·마감일', find: 'summary 현황 진행률 마감 상태 dday' },
  { type: 'recent', label: '최근 기록', hint: '프로젝트 기록 3개', find: 'log recent 기록 최근 일지' },
  { type: 'tasks', label: '할 일 모아보기', hint: '이 프로젝트에 연결된 할 일', find: 'tasks todo 할일 할 일 모아' },
];

/** Blocks that are not text: they have no text box. */
const EMBEDS: BlockType[] = ['summary', 'recent', 'tasks'];

export const COLORS: { key: BlockColor; label: string }[] = [
  { key: 'gray', label: '회색' }, { key: 'brown', label: '갈색' }, { key: 'orange', label: '주황' }, { key: 'yellow', label: '노랑' }, { key: 'green', label: '초록' },
  { key: 'blue', label: '파랑' }, { key: 'purple', label: '보라' }, { key: 'pink', label: '분홍' }, { key: 'red', label: '빨강' },
];
const SIZES: { value: BlockSize; label: string }[] = [{ value: 's', label: '작게' }, { value: '', label: '보통' }, { value: 'l', label: '크게' }, { value: 'xl', label: '아주 크게' }];

/** Classes for a block's size, text colour and highlight. */
const styleOf = (b: PageBlock) => [b.size && `sz-${b.size}`, b.color && `c-${b.color}`, b.bg && `bg-${b.bg}`].filter(Boolean).join(' ');
const LINKS: BlockType[] = ['video', 'bookmark'];
const isTextual = (b: PageBlock) => b.type !== 'divider' && b.type !== 'file' && b.type !== 'page' && !EMBEDS.includes(b.type) && !LINKS.includes(b.type);

const PLACEHOLDER: Record<BlockType, string> = {
  text: "글을 쓰거나 '/'로 블록을 추가해요", h1: '제목 1', h2: '제목 2', h3: '제목 3', todo: '할 일', bullet: '목록', number: '목록', quote: '인용', callout: '내용', code: '코드', divider: '', file: '', page: '', summary: '', recent: '', tasks: '', video: '', bookmark: '',
};
const LISTY: BlockType[] = ['todo', 'bullet', 'number'];
const SHORTCUTS: [RegExp, BlockType][] = [
  [/^# $/, 'h1'], [/^## $/, 'h2'], [/^### $/, 'h3'], [/^[-*] $/, 'bullet'], [/^1\. $/, 'number'], [/^\[ ?\] $/, 'todo'], [/^> $/, 'quote'], [/^```$/, 'code'],
];

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const newBlock = (type: BlockType = 'text', text = '', style: Pick<PageBlock, 'size' | 'color' | 'bg'> = {}): PageBlock => ({ id: uid(), type, text, checked: false, size: '', color: '', bg: '', fileId: '', pageId: '', ...style });

/** Position of each numbered item within its run of numbered blocks (0 for the others). */
function numbering(blocks: PageBlock[]) {
  let n = 0;
  return blocks.map((b, i) => (n = b.type === 'number' ? (blocks[i - 1]?.type === 'number' ? n + 1 : 1) : 0));
}

/** What a file block opens, for the read-only view. `open` is empty when the file is not part of what was shared. */
export type SharedFile = { name: string; size: number; open?: string; download?: string };

/** Read-only page body, for the shared link. */
export function BlockView({ blocks, fileInfo, embed }: { blocks: PageBlock[]; fileInfo?: (b: PageBlock) => SharedFile; embed?: (b: PageBlock) => ReactNode }) {
  const nums = numbering(blocks);
  if (!blocks.some((b) => b.type === 'divider' || b.type === 'file' || b.type === 'page' || EMBEDS.includes(b.type) || b.text.trim())) return null;
  // LINKS holds video and bookmark blocks; their text is the link.
  return (
    <div className="blocks">
      {blocks.map((b, i) => {
        const info = b.type === 'file' ? fileInfo?.(b) ?? { name: b.text, size: 0 } : null;
        return (
          <div key={b.id} className={`blk-row blk-${b.type} ${styleOf(b)} ${b.checked ? 'is-checked' : ''}`}>
            <div className="blk-body">
              <Marker block={b} n={nums[i]} />
              {info ? (
                <div className="file-chip">
                  <FileText />
                  <span className="blk-file-name">{info.name}</span>
                  {info.open ? (
                    <span className="row">
                      <a className="btn btn-sm" href={info.open} target="_blank" rel="noopener noreferrer">열기</a>
                      <a className="btn btn-sm" href={info.download}>받기</a>
                    </span>
                  ) : <span className="tiny muted">공유되지 않은 파일</span>}
                </div>
              ) : b.type === 'video' ? (b.text ? <VideoEmbed url={b.text} /> : null) : b.type === 'bookmark' ? (b.text ? <Bookmark url={b.text} /> : null) : b.type === 'divider' ? <hr className="blk-divider" /> : b.type === 'page' ? <span className="page-chip"><FileText />{b.text || '페이지'}</span> : EMBEDS.includes(b.type) ? (embed?.(b) ?? null) : b.type === 'code' ? <pre className="code"><code>{b.text}</code></pre> : <div className="blk-text"><Rich text={b.text} link={false} />{b.text ? '' : '\u00a0'}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Marker({ block, n, onToggle }: { block: PageBlock; n: number; onToggle?: (checked: boolean) => void }) {
  if (block.type === 'todo') return <input className="blk-check" type="checkbox" checked={block.checked} disabled={!onToggle} onChange={(e) => onToggle?.(e.target.checked)} aria-label="완료" />;
  if (block.type === 'bullet') return <span className="blk-mark" aria-hidden>•</span>;
  if (block.type === 'number') return <span className="blk-mark" aria-hidden>{n}.</span>;
  if (block.type === 'callout') return <span className="blk-mark" aria-hidden><Lightbulb size={17} /></span>;
  return null;
}

/**
 * A Notion-style body: every block is its own text box. Type "/" for the block menu, "# " "- " "[] "
 * and similar at the start for shortcuts, Enter to split, Backspace at the start to merge, Alt+↑/↓ to move.
 */
export function BlockEditor({ blocks, onChange, fileOf, onOpenFile, onPickFile, pages, embed }: {
  blocks: PageBlock[];
  onChange: (next: PageBlock[]) => void;
  /** Finds the file a file block points to: null if it is gone, undefined while the list is still loading. */
  fileOf: (id: string) => FileItem | null | undefined;
  onOpenFile: (file: FileItem) => void;
  /** Asks the user for a file; `done` runs with the pick. */
  onPickFile: (done: (file: FileItem) => void) => void;
  /** Project pages that can be linked to. */
  pages: { id: string; title: string; icon: string }[];
  /** The live card for a summary / recent / tasks block. */
  embed: (b: PageBlock) => ReactNode;
}) {
  const latest = useRef(blocks);
  latest.current = blocks;
  const refs = useRef(new Map<string, HTMLTextAreaElement>());
  const pending = useRef<{ id: string; at: number | 'end' } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; index: number } | null>(null);
  const [sel, setSel] = useState<{ id: string; s: number; e: number } | null>(null);
  const [pagePick, setPagePick] = useState<string | null>(null);
  const pageTitle = (id: string) => pages.find((p) => p.id === id)?.title;

  /** Put marks around text [a, z) of a block, or take them off again if they are already there. */
  function wrap(b: PageBlock, a: number, z: number, open: string, close: string) {
    const t = b.text;
    while (a < z && /\s/.test(t[a])) a++;
    while (z > a && /\s/.test(t[z - 1])) z--;
    if (a >= z) return;
    const off = t.slice(a - open.length, a) === open && t.slice(z, z + close.length) === close;
    const next = off ? t.slice(0, a - open.length) + t.slice(a, z) + t.slice(z + close.length) : t.slice(0, a) + open + t.slice(a, z) + close + t.slice(z);
    pending.current = { id: b.id, at: off ? z - open.length : z + open.length + close.length };
    setSel(null);
    onChange(latest.current.map((x) => (x.id === b.id ? { ...x, text: next } : x)));
  }
  const nums = numbering(blocks);

  // Put the caret where the last edit asked for, once the new blocks are on screen.
  useEffect(() => {
    const want = pending.current;
    const el = want && refs.current.get(want.id);
    if (!want || !el) return;
    pending.current = null;
    el.focus();
    const at = want.at === 'end' ? el.value.length : want.at;
    el.setSelectionRange(at, at);
  });

  // Every box grows with its text.
  useLayoutEffect(() => {
    const fit = () => refs.current.forEach((el) => { el.style.height = '0px'; el.style.height = `${el.scrollHeight}px`; });
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [blocks]);

  const set = (id: string, patch: Partial<PageBlock>) => onChange(blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const focusNow = (id: string, at: number | 'end') => {
    const el = refs.current.get(id);
    if (!el) return;
    el.focus();
    const pos = at === 'end' ? el.value.length : at;
    el.setSelectionRange(pos, pos);
  };
  const neighbor = (i: number, dir: 1 | -1) => {
    for (let j = i + dir; j >= 0 && j < blocks.length; j += dir) if (isTextual(blocks[j])) return blocks[j];
    return null;
  };
  const optionsFor = (b: PageBlock) => {
    const q = b.text.slice(1).trim().toLowerCase();
    return BLOCK_KINDS.filter((k) => !q || k.label.includes(q) || k.find.includes(q));
  };
  const menuOptions = (b: PageBlock) => (menu?.id === b.id && b.type !== 'code' && b.text.startsWith('/') ? optionsFor(b) : []);

  function choose(b: PageBlock, type: BlockType) {
    setMenu(null);
    if (type === 'file') {
      // Clear the "/" first so cancelling leaves an empty line, then turn this line into the file block.
      set(b.id, { text: '' });
      onPickFile((file) => {
        const now = latest.current;
        const last = now[now.length - 1]?.id === b.id;
        const turned = { ...now.find((x) => x.id === b.id)!, type: 'file' as const, text: file.original_name, fileId: file.id };
        const tail = last ? newBlock() : null;
        if (tail) pending.current = { id: tail.id, at: 0 };
        onChange([...now.map((x) => (x.id === b.id ? turned : x)), ...(tail ? [tail] : [])]);
      });
      return;
    }
    if (type === 'page') {
      set(b.id, { text: '' });
      setPagePick(b.id);
      return;
    }
    if (EMBEDS.includes(type)) {
      const after = newBlock();
      pending.current = { id: after.id, at: 0 };
      onChange(blocks.flatMap((x) => (x.id === b.id ? [{ ...x, type, text: '' }, after] : [x])));
      return;
    }
    if (LINKS.includes(type)) {
      const after = newBlock();
      onChange(blocks.flatMap((x) => (x.id === b.id ? [{ ...x, type, text: '' }, after] : [x])));
      return;
    }
    if (type === 'divider') {
      const after = newBlock();
      pending.current = { id: after.id, at: 0 };
      onChange(blocks.flatMap((x) => (x.id === b.id ? [{ ...x, type: 'divider' as const, text: '' }, after] : [x])));
      return;
    }
    pending.current = { id: b.id, at: 0 };
    set(b.id, { type, text: '', checked: false });
  }

  function addBelow(b: PageBlock) {
    const created = newBlock('text', '/');
    pending.current = { id: created.id, at: 'end' };
    setMenu({ id: created.id, index: 0 });
    onChange(blocks.flatMap((x) => (x.id === b.id ? [x, created] : [x])));
  }

  function move(i: number, dir: 1 | -1) {
    const j = i + dir;
    if (j < 0 || j >= blocks.length) return;
    const next = [...blocks];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  }

  function onText(b: PageBlock, value: string) {
    if (b.type === 'text') {
      const hit = SHORTCUTS.find(([re]) => re.test(value));
      if (hit) {
        setMenu(null);
        set(b.id, { type: hit[1], text: '' });
        return;
      }
    }
    set(b.id, { text: value });
    if (b.type !== 'code' && value.startsWith('/') && !value.includes('\n')) setMenu((m) => (m?.id === b.id ? m : { id: b.id, index: 0 }));
    else setMenu((m) => (m?.id === b.id ? null : m));
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>, b: PageBlock, i: number) {
    if (e.nativeEvent.isComposing) return; // Korean input: Enter/Backspace belong to the composition
    const el = e.currentTarget;
    const options = menuOptions(b);
    if ((e.metaKey || e.ctrlKey) && !e.altKey && b.type !== 'code' && el.selectionStart !== el.selectionEnd) {
      const k = e.key.toLowerCase();
      const marks: Record<string, [string, string]> = e.shiftKey ? { x: ['~~', '~~'] } : { b: ['**', '**'], i: ['*', '*'], e: ['`', '`'] };
      if (marks[k]) {
        e.preventDefault();
        return wrap(b, el.selectionStart, el.selectionEnd, marks[k][0], marks[k][1]);
      }
    }
    if (pagePick === b.id && e.key === 'Escape') {
      setPagePick(null);
      return;
    }
    if (menu && options.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setMenu({ id: b.id, index: (menu.index + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length });
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        choose(b, options[Math.min(menu.index, options.length - 1)].type);
        return;
      }
      if (e.key === 'Escape') {
        setMenu(null);
        return;
      }
    }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      pending.current = { id: b.id, at: el.selectionStart };
      move(i, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code') {
      e.preventDefault();
      if (b.type === 'text' && b.text.trim() === '---') return choose(b, 'divider');
      if (LISTY.includes(b.type) && b.text === '') {
        pending.current = { id: b.id, at: 0 };
        return set(b.id, { type: 'text' });
      }
      const at = el.selectionStart;
      const created = newBlock(LISTY.includes(b.type) ? b.type : 'text', b.text.slice(at), { size: b.size, color: b.color, bg: b.bg });
      pending.current = { id: created.id, at: 0 };
      onChange(blocks.flatMap((x) => (x.id === b.id ? [{ ...x, text: b.text.slice(0, at) }, created] : [x])));
      return;
    }
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    if (e.key === 'Backspace' && atStart) {
      if (b.type !== 'text') {
        e.preventDefault();
        pending.current = { id: b.id, at: 0 };
        return set(b.id, { type: 'text' });
      }
      const prev = blocks[i - 1];
      if (!prev) return;
      e.preventDefault();
      if (prev.type === 'divider') {
        pending.current = { id: b.id, at: 0 };
        return onChange(blocks.filter((x) => x.id !== prev.id));
      }
      if (prev.type === 'file') return; // never remove a file shortcut by accident; use the block menu
      pending.current = { id: prev.id, at: prev.text.length };
      onChange(blocks.flatMap((x) => (x.id === prev.id ? [{ ...x, text: x.text + b.text }] : x.id === b.id ? [] : [x])));
      return;
    }
    if (e.key === 'ArrowUp' && atStart && !e.shiftKey) {
      const prev = neighbor(i, -1);
      if (prev) {
        e.preventDefault();
        focusNow(prev.id, 'end');
      }
    }
    if (e.key === 'ArrowDown' && el.selectionStart === el.value.length && el.selectionEnd === el.value.length && !e.shiftKey) {
      const next = neighbor(i, 1);
      if (next) {
        e.preventDefault();
        focusNow(next.id, 0);
      }
    }
  }

  function clickBelow() {
    const last = blocks[blocks.length - 1];
    if (last && last.type === 'text' && !last.text) return focusNow(last.id, 0);
    const created = newBlock();
    pending.current = { id: created.id, at: 0 };
    onChange([...blocks, created]);
  }

  return (
    <div className="blocks is-editing">
      {blocks.map((b, i) => {
        const options = menuOptions(b);
        return (
          <div key={b.id} className={`blk-row blk-${b.type} ${styleOf(b)} ${b.checked ? 'is-checked' : ''}`}>
            <div className="blk-tools no-print">
              <button type="button" className="blk-tool" aria-label="아래에 블록 추가" onClick={() => addBelow(b)}><Plus /></button>
              <Menu align="left" trigger={(open) => <button type="button" className="blk-tool" aria-label="블록 메뉴" onClick={open}><GripVertical /></button>}>
                {() => (
                  <>
                    {isTextual(b) && b.type !== 'code' && (
                      <div className="fmt" onClick={(e) => e.stopPropagation()}>
                        {!['h1', 'h2', 'h3'].includes(b.type) && (
                          <>
                            <div className="fmt-label">글씨 크기</div>
                            <div className="fmt-row">
                              {SIZES.map((z) => <button key={z.label} type="button" className={(b.size ?? '') === z.value ? 'on' : ''} onClick={() => set(b.id, { size: z.value })}>{z.label}</button>)}
                            </div>
                          </>
                        )}
                        <div className="fmt-label">글자색</div>
                        <div className="fmt-swatches">
                          <button type="button" className={`swatch ${!b.color ? 'on' : ''}`} aria-label="기본 글자색" title="기본" onClick={() => set(b.id, { color: '' })}>A</button>
                          {COLORS.map((c) => <button key={c.key} type="button" className={`swatch c-${c.key} ${b.color === c.key ? 'on' : ''}`} aria-label={`글자색 ${c.label}`} title={c.label} onClick={() => set(b.id, { color: c.key })}>A</button>)}
                        </div>
                        <div className="fmt-label">하이라이트</div>
                        <div className="fmt-swatches">
                          <button type="button" className={`swatch ${!b.bg ? 'on' : ''}`} aria-label="하이라이트 없음" title="없음" onClick={() => set(b.id, { bg: '' })}>∅</button>
                          {COLORS.map((c) => <button key={c.key} type="button" className={`swatch bg-${c.key} ${b.bg === c.key ? 'on' : ''}`} aria-label={`하이라이트 ${c.label}`} title={c.label} onClick={() => set(b.id, { bg: c.key })} />)}
                        </div>
                      </div>
                    )}
                    <button type="button" disabled={i === 0} onClick={() => move(i, -1)}>위로 옮기기</button>
                    <button type="button" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}>아래로 옮기기</button>
                    <button type="button" onClick={() => onChange(blocks.flatMap((x) => (x.id === b.id ? [x, { ...x, id: uid() }] : [x])))}>복제</button>
                    <button type="button" className="danger" onClick={() => onChange(blocks.length > 1 ? blocks.filter((x) => x.id !== b.id) : [newBlock()])}>삭제</button>
                  </>
                )}
              </Menu>
            </div>
            <div className="blk-body">
              <Marker block={b} n={nums[i]} onToggle={(checked) => set(b.id, { checked })} />
              {b.type === 'divider' ? (
                <hr className="blk-divider" />
              ) : b.type === 'file' ? (
                (() => {
                  const f = fileOf(b.fileId ?? '');
                  return (
                    <button type="button" className="file-chip is-button" disabled={!f} onClick={() => f && onOpenFile(f)}>
                      <FileText />
                      <span className="blk-file-name">{f?.original_name ?? b.text}</span>
                      <span className="tiny muted">{f ? bytes(f.size) : f === null ? '지워졌거나 찾을 수 없는 파일' : ''}</span>
                    </button>
                  );
                })()
              ) : b.type === 'page' ? (
                (() => {
                  const target = pages.find((x) => x.id === b.pageId);
                  return target ? (
                    <Link className="page-chip" to={`/projects/${target.id}`}><PageIcon icon={target.icon} size={16} />{target.title}</Link>
                  ) : (
                    <span className="page-chip is-gone"><FileText />{b.text || '페이지'}<span className="tiny muted">찾을 수 없는 페이지</span></span>
                  );
                })()
              ) : EMBEDS.includes(b.type) ? (
                embed(b)
              ) : b.type === 'video' || b.type === 'bookmark' ? (
                <LinkBlockEditor type={b.type} url={b.text} onChange={(text) => set(b.id, { text })} />
              ) : (
                <>
                {focusId !== b.id && b.type !== 'code' && hasMarks(b.text) && (
                  <div
                    className="blk-text blk-rich"
                    onMouseDown={(e) => {
                      if ((e.target as HTMLElement).closest('a')) return;
                      e.preventDefault();
                      pending.current = { id: b.id, at: 'end' };
                      setFocusId(b.id);
                    }}
                  >
                    <Rich text={b.text} pageTitle={pageTitle} />
                  </div>
                )}
                {sel?.id === b.id && b.type !== 'code' && (
                  <div className="inline-bar no-print" role="toolbar" aria-label="글자 서식" onMouseDown={(e) => e.preventDefault()}>
                    <button type="button" title="굵게 (Ctrl+B)" aria-label="굵게" onClick={() => wrap(b, sel.s, sel.e, '**', '**')}><Bold /></button>
                    <button type="button" title="기울임 (Ctrl+I)" aria-label="기울임" onClick={() => wrap(b, sel.s, sel.e, '*', '*')}><Italic /></button>
                    <button type="button" title="취소선" aria-label="취소선" onClick={() => wrap(b, sel.s, sel.e, '~~', '~~')}><Strikethrough /></button>
                    <button type="button" title="코드 (Ctrl+E)" aria-label="코드" onClick={() => wrap(b, sel.s, sel.e, '`', '`')}><Code /></button>
                    <span className="inline-sep" aria-hidden />
                    <Menu align="left" trigger={(open) => <button type="button" title="글자색" aria-label="글자색" onClick={open}><Palette /></button>}>
                      {() => <div className="fmt"><div className="fmt-swatches">{COLORS.map((c) => <button key={c.key} type="button" className={`swatch c-${c.key}`} aria-label={`글자색 ${c.label}`} title={c.label} onClick={() => wrap(b, sel.s, sel.e, `{c:${c.key}|`, '}')}>A</button>)}</div></div>}
                    </Menu>
                    <Menu align="left" trigger={(open) => <button type="button" title="하이라이트" aria-label="하이라이트" onClick={open}><Highlighter /></button>}>
                      {() => <div className="fmt"><div className="fmt-swatches">{COLORS.map((c) => <button key={c.key} type="button" className={`swatch bg-${c.key}`} aria-label={`하이라이트 ${c.label}`} title={c.label} onClick={() => wrap(b, sel.s, sel.e, `{h:${c.key}|`, '}')} />)}</div></div>}
                    </Menu>
                    <Menu align="left" trigger={(open) => <button type="button" title="페이지 링크" aria-label="페이지 링크" onClick={open}><Link2 /></button>}>
                      {() => (
                        <div className="pick-list menu-pages">
                          {pages.length ? pages.map((pg) => <button key={pg.id} type="button" onClick={() => wrap(b, sel.s, sel.e, `[[p:${pg.id}|`, ']]')}><PageIcon icon={pg.icon} size={16} />{pg.title}</button>) : <span className="small muted pad">연결할 페이지가 없어요.</span>}
                        </div>
                      )}
                    </Menu>
                    <span className="inline-sep" aria-hidden />
                    <button type="button" title="이 블록의 서식 지우기" aria-label="서식 지우기" onClick={() => { pending.current = { id: b.id, at: 'end' }; setSel(null); set(b.id, { text: stripMarks(b.text) }); }}><RemoveFormatting /></button>
                  </div>
                )}
                <textarea
                  ref={(el) => { if (el) refs.current.set(b.id, el); else refs.current.delete(b.id); }}
                  className={`blk-input ${b.type === 'code' ? 'is-code' : ''} ${focusId !== b.id && b.type !== 'code' && hasMarks(b.text) ? 'is-hidden' : ''}`}
                  rows={1}
                  value={b.text}
                  spellCheck={b.type !== 'code'}
                  placeholder={focusId === b.id || blocks.length === 1 ? PLACEHOLDER[b.type] : ''}
                  onFocus={() => setFocusId(b.id)}
                  onBlur={() => { setMenu((m) => (m?.id === b.id ? null : m)); setPagePick((p) => (p === b.id ? null : p)); setFocusId((f) => (f === b.id ? null : f)); setSel((o) => (o?.id === b.id ? null : o)); }}
                  onSelect={(e) => {
                    const t = e.currentTarget;
                    const next = t.selectionStart !== t.selectionEnd ? { id: b.id, s: t.selectionStart, e: t.selectionEnd } : null;
                    setSel((old) => (old?.id === next?.id && old?.s === next?.s && old?.e === next?.e ? old : next));
                  }}
                  onChange={(e) => onText(b, e.target.value)}
                  onPaste={(e) => {
                    // A YouTube link pasted on an empty line becomes a video that plays on the page.
                    const pasted = e.clipboardData.getData('text').trim();
                    if (b.type === 'code' || b.text.trim() || !isUrl(pasted) || !youtube(pasted)) return;
                    e.preventDefault();
                    const after = newBlock();
                    pending.current = { id: after.id, at: 0 };
                    onChange(blocks.flatMap((x) => (x.id === b.id ? [{ ...x, type: 'video' as const, text: pasted }, after] : [x])));
                  }}
                  onKeyDown={(e) => onKey(e, b, i)}
                />
                </>
              )}
              {pagePick === b.id && (
                <div className="slash-menu" role="listbox" aria-label="링크할 페이지">
                  {pages.length ? pages.map((pg) => (
                    <button key={pg.id} type="button" role="option" aria-selected={false} onMouseDown={(e) => {
                      e.preventDefault();
                      setPagePick(null);
                      const now = latest.current;
                      const last = now[now.length - 1]?.id === b.id;
                      const tail = last ? newBlock() : null;
                      if (tail) pending.current = { id: tail.id, at: 0 };
                      onChange([...now.map((x) => (x.id === b.id ? { ...x, type: 'page' as const, text: pg.title, pageId: pg.id } : x)), ...(tail ? [tail] : [])]);
                    }}><b><PageIcon icon={pg.icon} size={16} /> {pg.title}</b></button>
                  )) : <span className="small muted pad">연결할 다른 페이지가 없어요.</span>}
                </div>
              )}
              {options.length > 0 && (
                <div className="slash-menu" role="listbox" aria-label="블록 종류">
                  {options.map((k, n) => (
                    <button key={k.type} type="button" role="option" aria-selected={n === (menu?.index ?? 0)} className={n === (menu?.index ?? 0) ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); choose(b, k.type); }}>
                      <b>{k.label}</b>
                      <span>{k.hint}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })}
      <div className="blk-tail no-print" onClick={clickBelow} aria-hidden />
    </div>
  );
}
