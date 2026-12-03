// 2026-12 アイコン統一: アプリ全体の絵文字を線画アイコン（lucide）に置き換える。
// ・絵文字は OS／フォントでカラー・白黒・大きさがばらつき、暗い画面で一番目立ってしまう。
//   線画は文字と同じ色（currentColor）で描くので、ホバー・無効・危険色にも自動で追従する。
// ・メニューやカード種別の表のような「データ」側は IconName（文字列）で持ち、描くのは <Icon> だけ。
//   menuBuilder.ts など JSX を持たないファイルからも名前で指定できる。
// ・→ ✓ ✗ ✕ ▶ ① などの記号は文字（モノクロ）なのでそのまま使う。
// ・文字列しか出せない所（トースト・title ツールチップ・<option>）には絵文字を入れない。
import type { CSSProperties } from "react";
import {
  Bot,
  MessageCircle,
  Search,
  FileText,
  Image,
  Box,
  Mic,
  Shuffle,
  Cog,
  Package,
  Folder,
  FolderOpen,
  FolderKanban,
  Link,
  Lock,
  Eye,
  Hand,
  Hourglass,
  Ear,
  PenLine,
  Volume2,
  Pause,
  Square,
  Globe,
  Paperclip,
  TriangleAlert,
  Music,
  Film,
  File,
  FileCode,
  FileArchive,
  FileSpreadsheet,
  Presentation,
  CircleHelp,
  Server,
  Brain,
  Camera,
  NotebookPen,
  Palette,
  Type,
  Inbox,
  Zap,
  Rocket,
  Keyboard,
  Sparkles,
  Hammer,
  Wrench,
  Lightbulb,
  Library,
  Puzzle,
  Trash2,
  RefreshCw,
  KeyRound,
  Monitor,
  StickyNote,
  Terminal,
  Play,
  Shapes,
  type LucideIcon,
} from "lucide-react";

const ICONS = {
  // ── AI・会話 ──
  agent: Bot, // エージェント・AI カード
  chat: MessageCircle, // チャット・おしゃべり
  brain: Brain, // 思考・考え中
  thought: Brain,
  ear: Ear, // 聞いています
  write: PenLine, // 文字にしています・編集
  speaker: Volume2, // 読み上げ
  mic: Mic, // 音声
  keyboard: Keyboard,
  llama: Server, // ローカル AI サーバ
  // ── 分類・種別 ──
  search: Search,
  text: FileText, // 文章・文書
  note: NotebookPen, // テキスト／Markdown
  image: Image,
  cube: Box, // 3D
  flow: Shuffle, // 流れを組む
  program: Cog, // プログラム・フィルタ・設定
  parts: Package, // 自分の部品・モジュール
  filter: Wrench, // フィルタ・コマンド・シェル（道具）。AI のカードは agent（ロボット）
  drop: Inbox,
  op: Zap, // トリガ・タイマ・ウォッチャ
  launcher: Rocket,
  sparkles: Sparkles, // ジェネレータ
  construct: Hammer, // コンストラクタ
  library: Library, // 文書の索引
  puzzle: Puzzle,
  terminal: Terminal, // シェル
  // ── ファイル ──
  file: File,
  folder: Folder,
  folderOpen: FolderOpen,
  project: FolderKanban,
  link: Link,
  music: Music,
  film: Film,
  code: FileCode,
  archive: FileArchive,
  sheet: FileSpreadsheet,
  slides: Presentation,
  palette: Palette,
  font: Type,
  sticky: StickyNote, // コメント
  paperclip: Paperclip,
  camera: Camera,
  // ── 状態・操作 ──
  lock: Lock,
  eye: Eye,
  hand: Hand,
  wait: Hourglass,
  pause: Pause,
  stop: Square,
  play: Play,
  globe: Globe,
  warn: TriangleAlert,
  help: CircleHelp,
  wrench: Wrench,
  hint: Lightbulb,
  trash: Trash2,
  refresh: RefreshCw,
  key: KeyRound,
  monitor: Monitor,
  shape: Shapes,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  size = "1.15em",
  strokeWidth = 1.75,
  style,
  title,
}: {
  name: IconName;
  size?: number | string;
  strokeWidth?: number;
  style?: CSSProperties;
  title?: string;
}) {
  const C = ICONS[name];
  return (
    <C
      size={size}
      strokeWidth={strokeWidth}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      style={{ flex: "0 0 auto", verticalAlign: "-0.2em", ...style }}
    />
  );
}

/** アイコン＋文字（文字の前に小さな間を空ける）。インライン要素の中でそのまま使う。 */
export function IconText({
  icon,
  children,
  gap = 5,
  size,
}: {
  icon: IconName;
  children?: React.ReactNode;
  gap?: number;
  size?: number | string;
}) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap }}>
      <Icon name={icon} size={size} style={{ verticalAlign: "unset" }} />
      {children}
    </span>
  );
}
