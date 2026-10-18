import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/**
 * Inline formatting inside a block's text, kept as plain characters so the saved text stays readable:
 *   **굵게**  *기울임*  ~~취소선~~  `코드`  {c:blue|색 글씨}  {h:yellow|하이라이트}  [[p:<id>|페이지 이름]]
 */
export type Node =
  | { t: 'text'; v: string }
  | { t: 'b' | 'i' | 's'; kids: Node[] }
  | { t: 'code'; v: string }
  | { t: 'c' | 'h'; key: string; kids: Node[] }
  | { t: 'page'; id: string; title: string };

const KEYS = /^(gray|brown|orange|yellow|green|blue|purple|pink|red)$/;
const UUID = /^[0-9a-f-]{36}$/i;

export function parse(src: string): Node[] {
  const out: Node[] = [];
  let buf = '';
  const flush = () => { if (buf) out.push({ t: 'text', v: buf }); buf = ''; };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if (rest[0] === '`' && (m = /^`([^`\n]+)`/.exec(rest))) { flush(); out.push({ t: 'code', v: m[1] }); i += m[0].length; continue; }
    if ((m = /^\[\[p:([^|\]]+)\|([^\]]*)\]\]/.exec(rest)) && UUID.test(m[1])) { flush(); out.push({ t: 'page', id: m[1], title: m[2] }); i += m[0].length; continue; }
    if ((m = /^\{([ch]):([a-z]+)\|/.exec(rest)) && KEYS.test(m[2])) {
      let depth = 1;
      let j = i + m[0].length;
      for (; j < src.length && depth; j++) depth += src[j] === '{' ? 1 : src[j] === '}' ? -1 : 0;
      if (!depth) { flush(); out.push({ t: m[1] as 'c' | 'h', key: m[2], kids: parse(src.slice(i + m[0].length, j - 1)) }); i = j; continue; }
    }
    const pair = rest.startsWith('**') ? '**' : rest.startsWith('~~') ? '~~' : rest[0] === '*' ? '*' : '';
    if (pair) {
      const end = src.indexOf(pair, i + pair.length);
      if (end > i + pair.length && !/^\s|\s$/.test(src.slice(i + pair.length, end))) {
        flush();
        out.push({ t: pair === '**' ? 'b' : pair === '~~' ? 's' : 'i', kids: parse(src.slice(i + pair.length, end)) });
        i = end + pair.length;
        continue;
      }
    }
    buf += src[i++];
  }
  flush();
  return out;
}

export const hasMarks = (src: string) => /[*~`]|\{[ch]:|\[\[p:/.test(src) && parse(src).some((n) => n.t !== 'text');

/** The text without any formatting marks. */
export function plain(nodes: Node[]): string {
  return nodes.map((n) => (n.t === 'text' || n.t === 'code' ? n.v : n.t === 'page' ? n.title : plain(n.kids))).join('');
}
export const stripMarks = (src: string) => plain(parse(src));

/** Draws the formatted text. `pageTitle` resolves a linked page's current name; `link` turns page links off (shared view). */
export function Rich({ text, pageTitle, link = true }: { text: string; pageTitle?: (id: string) => string | undefined; link?: boolean }) {
  const draw = (nodes: Node[]): ReactNode =>
    nodes.map((n, k) => {
      switch (n.t) {
        case 'text': return <Fragment key={k}>{n.v}</Fragment>;
        case 'b': return <strong key={k}>{draw(n.kids)}</strong>;
        case 'i': return <em key={k}>{draw(n.kids)}</em>;
        case 's': return <s key={k}>{draw(n.kids)}</s>;
        case 'code': return <code key={k} className="ic">{n.v}</code>;
        case 'c': return <span key={k} className={`c-${n.key}`}>{draw(n.kids)}</span>;
        case 'h': return <mark key={k} className={`bg-${n.key}`}>{draw(n.kids)}</mark>;
        case 'page': {
          const title = pageTitle?.(n.id) ?? n.title;
          return link ? <Link key={k} className="page-link" to={`/projects/${n.id}`} onClick={(e) => e.stopPropagation()}>{title}</Link> : <span key={k} className="page-link">{title}</span>;
        }
      }
    });
  return <>{draw(parse(text))}</>;
}
