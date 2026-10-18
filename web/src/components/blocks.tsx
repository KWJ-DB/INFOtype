import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { GripVertical, Plus } from 'lucide-react';
import { Menu } from './ui';
import type { BlockType, PageBlock } from '../lib/types';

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
];

const PLACEHOLDER: Record<BlockType, string> = {
  text: "글을 쓰거나 '/'로 블록을 추가해요", h1: '제목 1', h2: '제목 2', h3: '제목 3', todo: '할 일', bullet: '목록', number: '목록', quote: '인용', callout: '내용', code: '코드', divider: '',
};
const LISTY: BlockType[] = ['todo', 'bullet', 'number'];
const SHORTCUTS: [RegExp, BlockType][] = [
  [/^# $/, 'h1'], [/^## $/, 'h2'], [/^### $/, 'h3'], [/^[-*] $/, 'bullet'], [/^1\. $/, 'number'], [/^\[ ?\] $/, 'todo'], [/^> $/, 'quote'], [/^```$/, 'code'],
];

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const newBlock = (type: BlockType = 'text', text = ''): PageBlock => ({ id: uid(), type, text, checked: false });

/** Position of each numbered item within its run of numbered blocks (0 for the others). */
function numbering(blocks: PageBlock[]) {
  let n = 0;
  return blocks.map((b, i) => (n = b.type === 'number' ? (blocks[i - 1]?.type === 'number' ? n + 1 : 1) : 0));
}

/** Read-only page body, for the shared link. */
export function BlockView({ blocks }: { blocks: PageBlock[] }) {
  const nums = numbering(blocks);
  if (!blocks.some((b) => b.type === 'divider' || b.text.trim())) return null;
  return (
    <div className="blocks">
      {blocks.map((b, i) => (
        <div key={b.id} className={`blk-row blk-${b.type} ${b.checked ? 'is-checked' : ''}`}>
          <div className="blk-body">
            <Marker block={b} n={nums[i]} />
            {b.type === 'divider' ? <hr className="blk-divider" /> : b.type === 'code' ? <pre className="code"><code>{b.text}</code></pre> : <div className="blk-text">{b.text || ' '}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Marker({ block, n, onToggle }: { block: PageBlock; n: number; onToggle?: (checked: boolean) => void }) {
  if (block.type === 'todo') return <input className="blk-check" type="checkbox" checked={block.checked} disabled={!onToggle} onChange={(e) => onToggle?.(e.target.checked)} aria-label="완료" />;
  if (block.type === 'bullet') return <span className="blk-mark" aria-hidden>•</span>;
  if (block.type === 'number') return <span className="blk-mark" aria-hidden>{n}.</span>;
  if (block.type === 'callout') return <span className="blk-mark" aria-hidden>💡</span>;
  return null;
}

/**
 * A Notion-style body: every block is its own text box. Type "/" for the block menu, "# " "- " "[] "
 * and similar at the start for shortcuts, Enter to split, Backspace at the start to merge, Alt+↑/↓ to move.
 */
export function BlockEditor({ blocks, onChange }: { blocks: PageBlock[]; onChange: (next: PageBlock[]) => void }) {
  const refs = useRef(new Map<string, HTMLTextAreaElement>());
  const pending = useRef<{ id: string; at: number | 'end' } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; index: number } | null>(null);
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
    for (let j = i + dir; j >= 0 && j < blocks.length; j += dir) if (blocks[j].type !== 'divider') return blocks[j];
    return null;
  };
  const optionsFor = (b: PageBlock) => {
    const q = b.text.slice(1).trim().toLowerCase();
    return BLOCK_KINDS.filter((k) => !q || k.label.includes(q) || k.find.includes(q));
  };
  const menuOptions = (b: PageBlock) => (menu?.id === b.id && b.type !== 'code' && b.text.startsWith('/') ? optionsFor(b) : []);

  function choose(b: PageBlock, type: BlockType) {
    setMenu(null);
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
      const created = newBlock(LISTY.includes(b.type) ? b.type : 'text', b.text.slice(at));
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
          <div key={b.id} className={`blk-row blk-${b.type} ${b.checked ? 'is-checked' : ''}`}>
            <div className="blk-tools no-print">
              <button type="button" className="blk-tool" aria-label="아래에 블록 추가" onClick={() => addBelow(b)}><Plus /></button>
              <Menu align="left" trigger={(open) => <button type="button" className="blk-tool" aria-label="블록 메뉴" onClick={open}><GripVertical /></button>}>
                {() => (
                  <>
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
              ) : (
                <textarea
                  ref={(el) => { if (el) refs.current.set(b.id, el); else refs.current.delete(b.id); }}
                  className={`blk-input ${b.type === 'code' ? 'is-code' : ''}`}
                  rows={1}
                  value={b.text}
                  spellCheck={b.type !== 'code'}
                  placeholder={focusId === b.id || blocks.length === 1 ? PLACEHOLDER[b.type] : ''}
                  onFocus={() => setFocusId(b.id)}
                  onBlur={() => setMenu((m) => (m?.id === b.id ? null : m))}
                  onChange={(e) => onText(b, e.target.value)}
                  onKeyDown={(e) => onKey(e, b, i)}
                />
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
