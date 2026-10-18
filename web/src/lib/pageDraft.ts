import type { PageBlock, ProjectLog } from './types';
import { newBlock } from '../components/blocks';
import { stripMarks } from '../components/inline';

const norm = (b: PageBlock) => ({ id: b.id, type: b.type, text: b.text, checked: Boolean(b.checked), size: b.size ?? '', color: b.color ?? '', bg: b.bg ?? '', fileId: b.fileId ?? '', pageId: b.pageId ?? '' });
export const same = (a: PageBlock[], b: PageBlock[]) => JSON.stringify(a.map(norm)) === JSON.stringify(b.map(norm));
export const starting = (content?: PageBlock[]) => (content?.length ? content : [newBlock()]);

const draftKey = (id: string) => `infotype.draft.${id}`;
export function readDraft<T = PageBlock[]>(id: string): T | null {
  try {
    const raw = localStorage.getItem(draftKey(id));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && (!Array.isArray(parsed) || parsed.length) ? parsed : null;
  } catch {
    return null;
  }
}
export function writeDraft(id: string, value: unknown | null) {
  try {
    if (value) localStorage.setItem(draftKey(id), JSON.stringify(value));
    else localStorage.removeItem(draftKey(id));
  } catch {
    /* no draft kept; saving still works */
  }
}

/** The body of a log as blocks. Older logs kept plain text (or a code snippet); they open as blocks. */
export function logBlocks(log: Pick<ProjectLog, 'kind' | 'note' | 'content'> | null | undefined): PageBlock[] {
  if (!log) return [newBlock()];
  if (log.content?.length) return log.content;
  if (!log.note?.trim()) return [newBlock()];
  if (log.kind === 'code') return [newBlock('code', log.note)];
  return log.note.split('\n').map((line) => {
    const m = line.match(/^\s*(?:[-*•]\s+)(.*)$/);
    return m ? newBlock('bullet', m[1]) : newBlock('text', line);
  });
}

/** A one-line summary of a log for lists. */
export function logPreview(log: Pick<ProjectLog, 'kind' | 'note' | 'content'>, max = 140): string {
  const blocks = log.content?.length ? log.content : null;
  const text = blocks
    ? blocks.filter((b) => !['code', 'video', 'bookmark', 'file', 'page'].includes(b.type) && b.text?.trim()).map((b) => stripMarks(b.text)).join(' · ')
    : log.kind === 'code' ? '' : log.note.replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export const logHasCode = (log: Pick<ProjectLog, 'kind' | 'content'>) => log.kind === 'code' || Boolean(log.content?.some((b) => b.type === 'code'));
export const logTitle = (log: Pick<ProjectLog, 'title' | 'kind' | 'note' | 'content'>) =>
  log.title || (log.content?.length ? stripMarks(log.content.find((b) => b.text?.trim())?.text ?? '') : log.kind === 'code' ? '코드' : log.note.split('\n')[0]) || '제목 없는 기록';
