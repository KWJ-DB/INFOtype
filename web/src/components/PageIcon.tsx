import type { LucideIcon } from 'lucide-react';
import {
  BookOpen, Bot, Brain, Calculator, Camera, Car, Code, Cpu, Dumbbell, FileText, FlaskConical, Folder, Gamepad2, Globe, Heart,
  Languages, Laptop, Lightbulb, Microscope, Music, NotebookPen, Palette, PenTool, PersonStanding, Plane, Puzzle, Rocket, Sprout,
  Star, Target, Trophy, Wrench,
} from 'lucide-react';

/**
 * Page icons: drawn line icons on a soft tile. Saved as a short key ("car").
 */
export const PAGE_ICONS: { key: string; label: string; Icon: LucideIcon; hue: number }[] = [
  { key: 'folder', label: '폴더', Icon: Folder, hue: 215 },
  { key: 'car', label: '자동차', Icon: Car, hue: 205 },
  { key: 'bot', label: '로봇', Icon: Bot, hue: 250 },
  { key: 'laptop', label: '노트북', Icon: Laptop, hue: 225 },
  { key: 'book', label: '책', Icon: BookOpen, hue: 30 },
  { key: 'flask', label: '실험', Icon: FlaskConical, hue: 160 },
  { key: 'palette', label: '미술', Icon: Palette, hue: 330 },
  { key: 'music', label: '음악', Icon: Music, hue: 285 },
  { key: 'run', label: '운동', Icon: PersonStanding, hue: 10 },
  { key: 'sprout', label: '성장', Icon: Sprout, hue: 130 },
  { key: 'plane', label: '여행', Icon: Plane, hue: 195 },
  { key: 'wrench', label: '만들기', Icon: Wrench, hue: 40 },
  { key: 'note', label: '기록', Icon: NotebookPen, hue: 50 },
  { key: 'microscope', label: '탐구', Icon: Microscope, hue: 175 },
  { key: 'game', label: '게임', Icon: Gamepad2, hue: 265 },
  { key: 'idea', label: '아이디어', Icon: Lightbulb, hue: 48 },
  { key: 'camera', label: '사진', Icon: Camera, hue: 0 },
  { key: 'puzzle', label: '퍼즐', Icon: Puzzle, hue: 145 },
  { key: 'rocket', label: '도전', Icon: Rocket, hue: 15 },
  { key: 'star', label: '중요', Icon: Star, hue: 45 },
  { key: 'code', label: '코딩', Icon: Code, hue: 220 },
  { key: 'cpu', label: '전자', Icon: Cpu, hue: 185 },
  { key: 'calc', label: '수학', Icon: Calculator, hue: 230 },
  { key: 'lang', label: '언어', Icon: Languages, hue: 300 },
  { key: 'brain', label: '공부', Icon: Brain, hue: 320 },
  { key: 'target', label: '목표', Icon: Target, hue: 355 },
  { key: 'trophy', label: '대회', Icon: Trophy, hue: 42 },
  { key: 'globe', label: '세계', Icon: Globe, hue: 190 },
  { key: 'pen', label: '디자인', Icon: PenTool, hue: 275 },
  { key: 'gym', label: '체력', Icon: Dumbbell, hue: 5 },
  { key: 'heart', label: '봉사', Icon: Heart, hue: 345 },
];

export function findPageIcon(icon?: string | null) {
  if (!icon) return null;
  return PAGE_ICONS.find((x) => x.key === icon) ?? null;
}

export function PageIcon({ icon, size = 18, tile = true }: { icon?: string | null; size?: number; tile?: boolean }) {
  const found = findPageIcon(icon);
  const Icon = found?.Icon ?? FileText;
  const hue = found?.hue ?? 220;
  return (
    <span className={tile ? 'page-ic' : 'page-ic is-bare'} style={{ '--h': hue, '--s': `${size}px` } as React.CSSProperties} aria-hidden>
      <Icon size={Math.round(size * (tile ? 0.62 : 1))} strokeWidth={2} />
    </span>
  );
}
