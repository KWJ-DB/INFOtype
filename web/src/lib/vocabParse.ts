/**
 * Words pasted or typed from a vocabulary book, one per line, in whatever shape they come:
 *   "abandon 버리다", "001 abandon - 버리다", "abandon\t버리다\tHe abandoned the car.", "abandon: (v) 버리다, 포기하다"
 * and also the word on one line with its meaning on the next.
 */
export type Parsed = { word: string; meaning: string; example: string };

const KO = /[가-힣]/;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

export function parseWords(text: string): Parsed[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:\d+[.)]?|[-•·*□☐✓✔]+)\s+/, '').trim()).filter(Boolean);
  const out: Parsed[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // tab or | separated (a spreadsheet, a copied table): word, meaning, example
    const cells = line.split(/\t+|\s*\|\s*/).map(clean).filter(Boolean);
    if (cells.length >= 2 && !KO.test(cells[0])) { out.push({ word: cells[0], meaning: cells[1], example: cells.slice(2).join(' ') }); continue; }
    // the English part up to where the Korean (or a separator) begins
    const m = line.match(/^([A-Za-z][A-Za-z\s'’\-.~/()]*?)\s*(?:[-–—:=]+\s*|\s+)(?=[^A-Za-z\s]|\([a-z]{1,4}\.?\)|[a-z]{1,4}\.\s)(.+)$/);
    if (m && KO.test(m[2])) {
      const rest = clean(m[2]);
      // an English sentence after the meaning is the example
      const ex = rest.match(/^(.*?[가-힣][^A-Za-z]*)\s+([A-Z][^가-힣]{8,})$/);
      out.push({ word: clean(m[1]), meaning: clean(ex ? ex[1] : rest), example: ex ? clean(ex[2]) : '' });
      continue;
    }
    // just the word here, its meaning on the next line
    if (/^[A-Za-z][A-Za-z\s'’\-.~/]*$/.test(line) && lines[i + 1] && KO.test(lines[i + 1])) {
      out.push({ word: clean(line), meaning: clean(lines[i + 1]), example: '' });
      i++;
    }
  }
  return out.filter((w) => w.word.length <= 120);
}

/** The same word, written loosely (case, spaces, a dropped "to", brackets). */
export function sameWord(typed: string, word: string) {
  const n = (s: string) => s.toLowerCase().replace(/\([^)]*\)/g, '').replace(/^to\s+/, '').replace(/[^a-z'’\- ]/g, '').replace(/\s+/g, ' ').trim();
  return n(typed) !== '' && n(typed) === n(word);
}
