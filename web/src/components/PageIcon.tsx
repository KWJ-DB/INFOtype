import type { LucideIcon } from 'lucide-react';
import {
  BookOpen, Bot, Brain, Calculator, Camera, Car, Code, Cpu, Dumbbell, FileText, FlaskConical, Folder, Gamepad2, Globe, Heart,
  Languages, Laptop, Lightbulb, Microscope, Music, NotebookPen, Palette, PenTool, PersonStanding, Plane, Puzzle, Rocket, Sprout,
  Star, Target, Trophy, Wrench,
} from 'lucide-react';

/**
 * Page icons: drawn line icons on a soft tile instead of emoji. Saved as a short key ("car");
 * pages saved earlier with an emoji are shown with the matching icon.
 */
export const PAGE_ICONS: { key: string; label: string; Icon: LucideIcon; hue: number; emoji?: string }[] = [
  { key: 'folder', label: '폴더', Icon: Folder, hue: 215, emoji: '📁' },
  { key: 'car', label: '자동차', Icon: Car, hue: 205, emoji: '🚗' },
  { key: 'bot', label: '로봇', Icon: Bot, hue: 250, emoji: '🤖' },
  { key: 'laptop', label: '노트북', Icon: Laptop, hue: 225, emoji: '💻' },
  { key: 'book', label: '책', Icon: BookOpen, hue: 30, emoji: '📚' },
  { key: 'flask', label: '실험', Icon: FlaskConical, hue: 160, emoji: '🧪' },
  { key: 'palette', label: '미술', Icon: Palette, hue: 330, emoji: '🎨' },
  { key: 'music', label: '음악', Icon: Music, hue: 285, emoji: '🎵' },
  { key: 'run', label: '운동', Icon: PersonStanding, hue: 10, emoji: '🏃' },
  { key: 'sprout', label: '성장', Icon: Sprout, hue: 130, emoji: '🌱' },
  { key: 'plane', label: '여행', Icon: Plane, hue: 195, emoji: '✈️' },
  { key: 'wrench', label: '만들기', Icon: Wrench, hue: 40, emoji: '🛠️' },
  { key: 'note', label: '기록', Icon: NotebookPen, hue: 50, emoji: '📝' },
  { key: 'microscope', label: '탐구', Icon: Microscope, hue: 175, emoji: '🔬' },
  { key: 'game', label: '게임', Icon: Gamepad2, hue: 265, emoji: '🎮' },
  { key: 'idea', label: '아이디어', Icon: Lightbulb, hue: 48, emoji: '💡' },
  { key: 'camera', label: '사진', Icon: Camera, hue: 0, emoji: '📷' },
  { key: 'puzzle', label: '퍼즐', Icon: Puzzle, hue: 145, emoji: '🧩' },
  { key: 'rocket', label: '도전', Icon: Rocket, hue: 15, emoji: '🚀' },
  { key: 'star', label: '중요', Icon: Star, hue: 45, emoji: '⭐' },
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

const strip = (s: string) => s.replace(/️/g, '');
export function findPageIcon(icon?: string | null) {
  if (!icon) return null;
  return PAGE_ICONS.find((x) => x.key === icon || (x.emoji && strip(x.emoji) === strip(icon))) ?? null;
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
