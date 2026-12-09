// 右クリックメニューの構築（App.tsx から分離 — v1.3.2 リファクタリング）。
// 各ビルダーは「対象データ＋アクション群 → MenuItem[]」の純関数。
// ヒットテストと setMenu は App 側（handleContextMenu）に残す。
import { invoke } from "@tauri-apps/api/core";
import type { MenuItem } from "./ContextMenu";
import { parseStroke, type ShapeInfo } from "../objects/ShapeCard";
import { SHAPE_PRESETS, presetOf, shapeGeometry } from "../shapes/presets";
import type { NoteInfo, VirtualBodyInfo } from "../model";
import { SHAPE_COLORS, THEME_GROUPS, isTextMime, lostOf, lostRealOf, isInternalReal } from "../model";

// App のハンドラ群。メニュー項目はすべてこの窓口経由で実行する。
export interface MenuActions {
  // サブメニューを同位置に開き直す（既存メニューのクローズ後に）。
  openSubmenu: (items: MenuItem[]) => void;
  // 空きキャンバス
  contextPlace: (x: number, y: number) => void;
  // v1.3.11 #8/#9 → メニュー再編（2026-07-12）: OSの新規作成ダイアログ方式（Office等、
  // 空だと壊れる形式の受け皿としてサブメニュー末尾に残す）。
  newFile: (x: number, y: number) => void;
  // メニュー再編（2026-07-12）: 型（拡張子）を選んで空の仮身カードを即作る（テキストカード統合）。
  createEmptyFile: (ext: string, x: number, y: number) => void;
  // 同上・任意の拡張子を入力して作る。
  createEmptyFileOther: (x: number, y: number) => void;
  addNote: (x: number, y: number) => void;
  paste: (x: number, y: number) => void;
  shapeAdd: (kind: string, x: number, y: number) => void;
  addUrl: (x: number, y: number) => void;
  // v1.4 オートフロー
  addFilter: (builtin: string, x: number, y: number) => void;
  runFlow: (id: string) => void;
  // v1.5.5 WS-P2 B: 終端カードから上流の到達集合を静的検査（実行しない）→評価レポートカード。
  evaluateFlow: (id: string) => void;
  // v1.8.7 実行トレース: カードの直近の実行記録（入力・出力・エラー）を表示。
  showTrace: (id: string, label: string) => void;
  // v1.8.7 デバッグモード（実行ログに中身・stderr まで記録）のトグル。
  toggleDebugTrace: () => void;
  // v1.11 MCP 接続（AIエージェントからの操作口）の有効/無効トグル。
  toggleMcp: () => void;
  // v1.8.7 途中出力スイッチ（emit_mid）: パイプラインの途中でも出力をキャンバスへ出す。
  toggleEmitMid: (id: string, currentSpec: string) => void;
  // v1.5.5: タイマ/ウォッチャの稼働/停止トグル（構成中の誤発火防止スイッチ）。
  toggleOpPause: (id: string) => void;
  /** v1.10 音声カード: 発話の受け皿カード（書き出し先ファイル）を右隣に置く。 */
  placeVoiceInbox: (id: string) => void;
  // v1.3.11 ランチャー（一般プログラム/cmd/PowerShell の登録・起動）
  addLauncher: (builtin: string, x: number, y: number) => void;
  runLauncher: (id: string) => void;
  // v1.3.11 ランチャーライブラリ（一度登録→リスト）
  addLibraryLauncher: (name: string, x: number, y: number) => void;
  saveLauncherToLibrary: (id: string) => void;
  deleteLibraryLauncher: (name: string) => void;
  editFilter: (id: string, current: string) => void;
  // v1.5.3 WS-P1: 入力（flow矢印）の順序編集ダイアログ（{inN}・セレクタの採用順）。
  inputOrder: (id: string, label: string) => void;
  // v1.5 フィルタライブラリ（アプリ共通・プロジェクト横断）
  saveFilterToLibrary: (id: string) => void;
  addLibraryFilter: (name: string, x: number, y: number) => void;
  deleteLibraryFilter: (name: string) => void;
  // v1.5.12 メニュー再編: ライブラリ登録名の変更（右クリック「名前の編集」。
  // 「カテゴリ/名前」でメニューが畳まれるので、これがカテゴリ移動も兼ねる）。
  renameLibrary: (kind: "launcher" | "filter" | "module", name: string) => void;
  // 既存カテゴリへの移動（category="" はカテゴリから出して平置きへ）。
  moveLibraryCategory: (kind: "launcher" | "filter" | "module", name: string, category: string) => void;
  // v1.5.8 WS-M M2: モジュールライブラリ（AppData/modules・共有とモジュール設計 §10）
  saveModuleToLibrary: (shapeId: string) => void;
  addLibraryModule: (name: string, x: number, y: number) => void;
  deleteLibraryModule: (name: string) => void;
  // T3 決着: 全個人フィルタ・ランチャー・モジュールをプロジェクトへ書き出し（バックアップ代用）。
  exportLibraries: () => void;
  // v1.5.9: プロジェクトの「ライブラリバックアップ」から選んで個人ライブラリへ戻す（読み戻し）。
  importLibraries: () => void;
  feedDrop: (id: string) => void;
  runDrop: (id: string) => void;
  newSubproject: (sibling: boolean, x: number, y: number) => void;
  linkProject: (x: number, y: number) => void;
  // メニュー再編（2026-07-12）: 登録済み（最近開いた）プロジェクトの一覧から選んでリンク
  // カードを置く（旧・矢印引き出しメニューの「既存プロジェクトへのリンク」を1階層目へ移設。
  // フォルダ選択で新規登録する linkProject とは別の入口）。
  linkRegisteredProject: (x: number, y: number) => void;
  // v1.8.8: プロジェクトフォルダ直下のフォルダ（内包プロジェクト／普通のフォルダ）への
  // リンクカードを置く（非同期で一覧取得→サブメニュー）。
  linkInnerFolders: (x: number, y: number) => void;
  commitAll: () => void;
  // v1.4.19 カードを検索: ライブ検索→フォーカス（Ctrl+F）。
  openSearch: () => void;
  // v1.4.19 ゴミ箱を開く: 削除済みの一覧・復活・完全削除（空にする）。
  openTrash: () => void;
  // v1.4.15 データの掃除A: UNDO/REDO履歴＋サムネイル・一時プレビューのキャッシュを掃除。
  cleanCaches: () => void;
  // v1.4.15 データの掃除B（正規化）: どのカードからも参照されない孤立CASデータを削除。
  gcCas: () => void;
  // v1.9.1: 実体喪失の実身を、今のプロジェクトフォルダの中から探して繋ぎ直す（フォルダごと移動の後など）。
  repairLinks: () => void;
  setTheme: (key: string) => void;
  // v1.4.16 遊び心: 画面全体の明るさ・コントラストのお手軽調整。
  uiAdjust: (kind: "brighter" | "darker" | "contrastUp" | "contrastDown" | "reset") => void;
  // v1.3.4: メニューの説明ツールチップ表示のオン/オフ。
  toggleMenuHints: () => void;
  // v1.4.29: カードの説明ツールチップ表示のオン/オフ（メニューとは別系統）。
  toggleCardHints: () => void;
  /// v1.5.4 WS-P2: リクエスト矢印（req・破線琥珀）の表示トグル。
  toggleReqArrows: () => void;
  /// v2.1: 操作が無いとき「表示のみ」へ切り替わるまでの時間を変える。
  setEditIdle: () => void;
  switchProject: () => void;
  // v1.4.12: キーボードショートカット一覧（? / F1 でも開閉）。
  showHelp: () => void;
  // 選択
  focusSelection: () => void;
  // v1.4.12: 関係矢印でつながった連結成分（つながり）をまるごと選択（Alt+クリックと同じ）。
  selectConnected: (id: string) => void;
  alignSelected: (mode: "row" | "col" | "grid" | "grid-keep" | "dist-h" | "dist-v") => void;
  bulkCommit: () => void;
  bulkUncommit: () => void;
  bulkDelete: () => void;
  // v1.4.14: 選択した部分グラフ（カード＋コメント＋内部の関係矢印）を別プロジェクトへ
  // コピー／移動する。送り先は最近のプロジェクト一覧から選ぶ（sendSelection が非同期で
  // 一覧を取得してサブメニューを開く）。
  sendSelection: (mode: "copy" | "move") => void;
  // v1.3.4 クリップボード持ち出し（選択カードをファイルとして）
  copyFiles: (ids: string[]) => void;
  /** v1.3.8 (G6): 画像カードをビットマップ(CF_DIB)としてクリップボードへ。 */
  copyImage: (id: string) => void;
  // カード
  // v1.3.9 ①: 閲覧（ダブルクリックと同じ非破壊ディスパッチ）。メニュー先頭に置く。
  view: (id: string) => void;
  openObject: (id: string) => void;
  openDefault: (id: string) => void;
  openWith: (id: string) => void;
  commitReveal: (id: string) => void;
  // v1.3.11 #1: 借用元（origin_path）が属するプロジェクトを開く（無ければフォルダ）。
  openOriginProject: (path: string) => void;
  // v1.3.11 #12: リンクフォルダの参照先を選び直す（リンク切れの繋ぎ直し）。
  relinkFolder: (id: string, currentPath: string) => void;
  // v1.8.8: プロジェクトカードの参照先を選び直す（移動・改名したプロジェクトへの繋ぎ直し）。
  relinkProject: (id: string, currentPath: string) => void;
  // v1.3.9 問題点2: 実体喪失の実身を救う2経路。
  relink: (id: string) => void;
  restoreFromCas: (id: string) => void;
  editInCanvas: (id: string) => void;
  expandView: (id: string) => void;
  collapse: (id: string) => void;
  viewTemp: (id: string) => void;
  recommit: (id: string) => void;
  uncommit: (id: string) => void;
  duplicate: (id: string) => void;
  // v1.3.6 変更②: この仮身が指す内容を独立した内部実身にする（元ファイルから独立）。
  makeReal: (id: string) => void;
  renameObject: (id: string, current: string) => void;
  // v1.3.10: 実身の実ファイルを TexoS から改名（仮身は window_of で追従）。
  renameReal: (id: string, current: string) => void;
  setMemo: (id: string, current: string) => void;
  changeUrl: (id: string, current: string) => void;
  // v1.7 P2 URLカードの仮身昇格: 更新確認（条件付きGET→マークのみ）／再取得（新実身＋系譜更新）
  checkUrlUpdate: (id: string) => void;
  refetchUrl: (id: string) => void;
  // 一括「このプロジェクトのURLカードの更新を確認」（キャンバスメニュー）
  checkAllUrlUpdates: () => void;
  deleteObject: (id: string) => void;
  requestDelete: (id: string) => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;
  // コメント（付箋）
  noteStyle: (id: string, fontSize: number, bold: boolean) => void;
  // v1.4.16 付箋の充実: 色を設定（null=既定の黄に戻す）／自由なカラーピッカーを開く。
  noteColor: (id: string, color: string | null) => void;
  noteColorPick: (id: string) => void;
  // v1.4.16 付箋の充実: 先頭行を見出しにするフォントサイズ（null=見出しなし）。
  noteTitle: (id: string, titleSize: number | null) => void;
  // v1.12.3 付箋の見た目: 傾き・フォント・文字色（0・空文字=既定へ）／文字色のピッカー／
  // 「その他の…」の自由入力（文字サイズ・傾き・フォント名）。
  noteLook: (id: string, look: { rotation?: number; fontFamily?: string; textColor?: string }) => void;
  noteTextColorPick: (id: string) => void;
  noteLookPrompt: (id: string, kind: "size" | "rotation" | "font") => void;
  // v1.3.5: コメント内容から独立したテキスト仮身カードを作成（実身化の後継）。
  noteToTextCard: (id: string) => void;
  deleteNote: (id: string) => void;
  // 図形
  shapeClickSelect: (id: string) => void;
  // v1.4.23 ③: 選択部（カード＋コメント）を囲む図形を新規作成して選択状態にする。
  /** 選択（カード・コメント・図形）を囲む図形を作る。kind 省略時は角丸四角。 */
  shapeAroundSelection: (kind?: string) => void;
  // v1.4.25 ⑤: 図形グリッドスナップのオン/オフ切替と、全図形の強制スナップ。
  toggleShapeSnap: () => void;
  // v1.5.6 WS-M M1: 図形ロック＋モジュール化。
  shapeToggleLock: (id: string, locked: boolean) => void;
  modularizeShape: (id: string) => void;
  /// ロック時スナップショットのメンバーを id で選択（外に出たメンバーの回収手段）。
  selectShapeMembers: (id: string) => void;
  // v1.5.6 WS-M M1: IN/OUT バーチャルカードの溶解（矢印を直結に戻して消す）。
  dissolveOp: (id: string) => void;
  snapAllShapes: () => void;
  shapeStyle: (id: string, fill: string, opacity: number) => void;
  /** 図形の表現力 段階1: 中を編集に入る。 */
  shapeEdit: (id: string) => void;
  /** 図形の表現力 段階1: 形・線を変える（stroke=null で線を自動に戻す）。 */
  shapeForm: (id: string, patch: { kind?: string; stroke?: string | null }) => void;
  shapeRotate: (id: string, deg: number) => void;
  shapeFitToCards: (id: string) => void;
  shapeAlignGrid: (id: string) => void;
  // v1.5.12: 配置を保って重なり解消＋図形フィット。
  shapeArrangeKeep: (id: string) => void;
  shapeLabel: (id: string, current: string) => void;
  shapeZ: (id: string, front: boolean) => void;
  shapeDelete: (id: string) => void;
  /** 図形どうしをつなぐ線: 矢尻・線の形・線の見た目を変える。 */
  lineUpdate: (id: string, patch: { head?: "end" | "start" | "none"; route?: "elbow" | "straight"; stroke?: string | null }) => void;
  /** 線の文字を変える。 */
  lineLabel: (id: string) => void;
  /** 線でつながった図形と線を全部選ぶ（2段目の選択）。 */
  selectShapeConnected: (id: string) => void;
}

// v1.3.4: 区切り線アイテム。グループ間に挟む。
const DIV: MenuItem = { divider: true, label: "", onClick: () => {} };

// 図形の表現力 段階1 §7: 形の一覧のメニュー項目（その形の線画を添える）。
function presetMenuItems(category: "basic" | "flow", pick: (kind: string) => void, current?: string): MenuItem[] {
  return SHAPE_PRESETS.filter((p) => p.category === category).map((p) => {
    // 22x16 の枠に、その形の縦横比で収めた小さな線画。
    const [dw, dh] = p.defaultSize;
    const k = Math.min(22 / dw, 16 / dh);
    const w = dw * k, h = dh * k;
    const g = shapeGeometry(p.id, w, h, 0);
    const ox = (22 - w) / 2, oy = (16 - h) / 2;
    const shapePath = `${g.d} ${g.decor}`.replace(/([MLCA])([^MLCAZ]*)/g, (_m, cmd: string, args: string) => {
      const n = args.trim().split(/\s+/).map(Number);
      if (cmd === "A") return `A${n[0]} ${n[1]} ${n[2]} ${n[3]} ${n[4]} ${n[5] + ox} ${n[6] + oy} `;
      const out: number[] = [];
      for (let i = 0; i < n.length; i += 2) out.push(n[i] + ox, n[i + 1] + oy);
      return `${cmd}${out.join(" ")} `;
    });
    return {
      label: (current === undefined ? "" : current === p.id ? "✓ " : "　") + p.name,
      shapePath,
      onClick: () => pick(p.id),
    };
  });
}

// 線の色（塗りの色と同じ並び＋白・黒）。
const STROKE_COLORS: [string, string][] = [...SHAPE_COLORS, ["白", "#f2f4f8"], ["黒", "#1b1e24"]];

// v1.3.4: 先頭・末尾・連続する区切り線を畳む（条件分岐で空グループになっても綺麗に）。
function compact(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const it of items) {
    if (it.divider) {
      if (out.length === 0 || out[out.length - 1].divider) continue;
    }
    out.push(it);
  }
  while (out.length && out[out.length - 1].divider) out.pop();
  return out;
}

// v1.3 メモ⑦: 選択カードの整列（2枚以上選択時のみメニューに出す）。
export function buildAlignItems(a: MenuActions): MenuItem[] {
  return [
    { label: "横一列に整列（水平）", onClick: () => a.alignSelected("row") },
    { label: "縦一列に整列（垂直）", onClick: () => a.alignSelected("col") },
    {
      label: "格子状に整列",
      hint: "選択を重なりなく格子に詰め直します。並び順は矢印の上流→下流を優先、同順位は作った順（左→右・上→下）。",
      onClick: () => a.alignSelected("grid"),
    },
    {
      label: "重なりを解消して配置",
      hint: "位置関係（思考の流れ）はそのままに、重なりだけ解消して格子に置き直します。",
      onClick: () => a.alignSelected("grid-keep"),
    },
    { label: "横方向に均等配置", onClick: () => a.alignSelected("dist-h") },
    { label: "縦方向に均等配置", onClick: () => a.alignSelected("dist-v") },
  ];
}

// v1.3 メモ２追加④: 選択カードへの一括操作（対象件数つき）。
export function buildBulkItems(
  counts: { commitable: number; uncommitable: number; total: number; notes: number; ids: string[] },
  a: MenuActions
): MenuItem[] {
  return [
    {
      label: `まとめて実身化（${counts.commitable}件）`,
      hint: "選択した仮身をまとめてプロジェクトに保存し、実身（実体）にします。",
      disabled: !counts.commitable,
      onClick: () => a.bulkCommit(),
    },
    {
      label: `まとめて仮身に戻す（${counts.uncommitable}件）`,
      hint: "選択した実身をまとめて参照（仮身）に戻し、プロジェクト内の実体を消します。",
      disabled: !counts.uncommitable,
      onClick: () => a.bulkUncommit(),
    },
    {
      label: `まとめてクリップボードにコピー（${counts.total}件）`,
      hint: "選択カードをファイルとしてOSのクリップボードへ。未保存の仮身は自動で実身化されます。",
      shortcut: "Ctrl+C",
      disabled: !counts.total,
      onClick: () => a.copyFiles(counts.ids),
    },
    {
      label: "選択を別プロジェクトへ...",
      hint: "選択したカード・コメントと、その内部の関係矢印を別プロジェクトへコピー／移動します。フィルタ等の設定も引き継ぎます。",
      disabled: !counts.total,
      onClick: () =>
        a.openSubmenu([
          {
            label: "仮身化してコピー...",
            hint: "送り先には仮身として置きます（中身は元プロジェクトのファイルを指す窓＝元に依存）。元プロジェクトはそのまま残ります。",
            onClick: () => a.sendSelection("copy"),
          },
          {
            label: "実身化して移動...",
            hint: "送り先に独立した実身（実ファイル）として置き、元プロジェクトからは削除します。実体が移るため Ctrl+Z では復活できません（元にも残す場合は「仮身化してコピー」を）。",
            onClick: () => a.sendSelection("move"),
          },
        ]),
    },
    {
      // v1.4.30: 選択コメントも一緒に消えるようになったため件数に含める。
      label: `まとめて削除（${counts.total + counts.notes}件）`,
      danger: true,
      shortcut: "Delete",
      onClick: () => a.bulkDelete(),
    },
  ];
}

// v1.4.16 付箋の充実: テーマ（暗色）に馴染む控えめな付箋カラーのパレット。
// 値は付箋の背景色（hex）。文字色・枠は NoteCard が明度から自動決定する。
export const NOTE_COLORS: [string, string][] = [
  ["イエロー", "#3f3a1e"],
  ["オレンジ", "#402c1c"],
  ["グリーン", "#233c2b"],
  ["ティール", "#1f332f"],
  ["ブルー", "#223247"],
  ["パープル", "#322544"],
  ["ピンク", "#3f2330"],
  ["グレー", "#2f3542"],
];

// v1.12.3: 付箋のフォント（Windows 10/11 に標準で入っているもの）。値は font-family 名。
export const NOTE_FONTS: [string, string][] = [
  ["游ゴシック", "Yu Gothic"],
  ["游明朝", "Yu Mincho"],
  ["メイリオ", "Meiryo"],
  ["BIZ UDPゴシック", "BIZ UDPGothic"],
  ["BIZ UDP明朝", "BIZ UDPMincho"],
  ["UD デジタル 教科書体", "UD Digi Kyokasho NK-R"],
  ["等幅（BIZ UDゴシック）", "BIZ UDGothic"],
];

// v1.12.3: 付箋の文字色（暗い付箋でも明るい付箋でも読める、はっきりした色）。
export const NOTE_TEXT_COLORS: [string, string][] = [
  ["白", "#ffffff"],
  ["黒", "#161616"],
  ["赤", "#ff6b6b"],
  ["オレンジ", "#ffa94d"],
  ["黄", "#ffe066"],
  ["緑", "#69db7c"],
  ["青", "#74c0fc"],
  ["紫", "#b197fc"],
];

export function buildNoteMenu(
  noteId: string,
  note: NoteInfo | undefined,
  a: MenuActions
): MenuItem[] {
  const cur = note ?? {
    font_size: 13, bold: false, title_size: null, rotation: null, font_family: null, text_color: null,
  };
  const bodySizes: [string, number][] = [
    ["極小", 11],
    ["小", 13],
    ["中", 15],
    ["大", 18],
    ["特大", 24],
    ["30", 30],
    ["36", 36],
    ["48", 48],
    ["60", 60],
    ["72", 72],
  ];
  const titleSizes: [string, number][] = [
    ["小", 18],
    ["中", 22],
    ["大", 28],
    ["特大", 36],
    ["48", 48],
    ["60", 60],
    ["72", 72],
  ];
  // 傾き: 負=左（反時計回り）・正=右（時計回り）。
  const rotations = [-90, -45, -30, -15, -10, -5, 5, 10, 15, 30, 45, 90];
  const rot = cur.rotation ?? 0;
  return [
    { label: note?.file_ref ? "リンクテキスト" : "コメント", onClick: () => {}, header: true },
    {
      label: "文字サイズ ...",
      hint: "本文（見出し行以外）のフォントサイズを選びます。",
      onClick: () =>
        a.openSubmenu(
          bodySizes.map(([n, s]) => ({
            label: (Math.round(cur.font_size) === s ? "✓ " : "　") + (n === String(s) ? n : `${n}（${s}）`),
            onClick: () => a.noteStyle(noteId, s, cur.bold),
          })).concat([{ label: "　その他のサイズ...", onClick: () => a.noteLookPrompt(noteId, "size") }])
        ),
    },
    {
      label: cur.bold ? "太字を解除" : "太字",
      onClick: () => a.noteStyle(noteId, cur.font_size, !cur.bold),
    },
    {
      label: "見出し行 ...",
      hint: "先頭行を見出しとして大きく太字で表示します（残りは本文サイズ）。マップの案内役に。",
      onClick: () =>
        a.openSubmenu([
          {
            label: (cur.title_size == null ? "✓ " : "　") + "オフ（見出しなし）",
            onClick: () => a.noteTitle(noteId, null),
          },
          ...titleSizes.map(([n, s]) => ({
            label: (cur.title_size === s ? "✓ " : "　") + (n === String(s) ? n : `${n}（${s}）`),
            onClick: () => a.noteTitle(noteId, s),
          })),
        ]),
    },
    {
      label: "フォント ...",
      hint: "付箋の書体を変えます。一覧にないフォントは「その他のフォント名...」で名前を入れます。",
      onClick: () =>
        a.openSubmenu([
          {
            label: (!cur.font_family ? "✓ " : "　") + "標準",
            onClick: () => a.noteLook(noteId, { fontFamily: "" }),
          },
          ...NOTE_FONTS.map(([name, family]) => ({
            label: (cur.font_family === family ? "✓ " : "　") + name,
            onClick: () => a.noteLook(noteId, { fontFamily: family }),
          })),
          { label: "　その他のフォント名...", onClick: () => a.noteLookPrompt(noteId, "font") },
        ]),
    },
    {
      label: "傾き ...",
      hint: "付箋を傾けて置きます（見出しや貼り紙の演出に）。矢印・選択の当たりは傾けない元の四角のままです。",
      onClick: () =>
        a.openSubmenu([
          {
            label: (rot === 0 ? "✓ " : "　") + "なし",
            onClick: () => a.noteLook(noteId, { rotation: 0 }),
          },
          ...rotations.map((d) => ({
            label: (rot === d ? "✓ " : "　") + (d < 0 ? `左に ${-d}°` : `右に ${d}°`),
            onClick: () => a.noteLook(noteId, { rotation: d }),
          })),
          { label: "　その他の角度...", onClick: () => a.noteLookPrompt(noteId, "rotation") },
        ]),
    },
    {
      label: "文字色 ...",
      hint: "文字の色を変えます。「自動」は背景色の明るさに合わせて読みやすい色を選びます。",
      onClick: () =>
        a.openSubmenu([
          {
            label: (!cur.text_color ? "✓ " : "　") + "自動（背景に合わせる）",
            onClick: () => a.noteLook(noteId, { textColor: "" }),
          },
          ...NOTE_TEXT_COLORS.map(([name, hex]) => ({
            label: name,
            swatch: hex,
            onClick: () => a.noteLook(noteId, { textColor: hex }),
          })),
          { label: "その他の色...", onClick: () => a.noteTextColorPick(noteId) },
        ]),
    },
    {
      label: "背景色 ...",
      hint: "付箋の色を変えます。マップの案内役として色分けできます。",
      onClick: () =>
        a.openSubmenu([
          {
            label: "標準（既定の黄）",
            swatch: "#3a3520",
            onClick: () => a.noteColor(noteId, null),
          },
          ...NOTE_COLORS.map(([name, hex]) => ({
            label: name,
            swatch: hex,
            onClick: () => a.noteColor(noteId, hex),
          })),
          { label: "その他の色...", onClick: () => a.noteColorPick(noteId) },
        ]),
    },
    // v1.3.5: コメントの内容から独立したテキスト仮身カードを作る（コメントは不変）。
    // コピペで作るテキスト仮身（create_text_object）と全く同じ。実身化（旧）は廃止。
    {
      label: "内容でテキストカードを作成",
      hint: "内容からテキスト仮身カードを作ります。コピペで作るテキストカードと同じで、独立した新カード（リンク矢印は引き継ぎません）。コメントはそのまま残ります。",
      onClick: () => a.noteToTextCard(noteId),
    },
    { label: "削除", danger: true, shortcut: "Delete", onClick: () => a.deleteNote(noteId) },
  ];
}

interface ObjectMenuCtx {
  selected: Set<string>;
  expanded: Set<string>;
  alignItems: MenuItem[];
  bulkItems: MenuItem[];
}

export function buildObjectMenu(
  targetId: string,
  obj: VirtualBodyInfo | undefined,
  ctx: ObjectMenuCtx,
  a: MenuActions
): MenuItem[] {
  // v1.4.x ③: 選択系（selItems）とz順（zOrderItems）を分離。通常カードでは前者を
  // 「選択」グループ、後者は「その他の機能」サブメニューに振り分けて項目を削減する。
  // 他種カード（プロジェクト/URL/フォルダ等）は従来どおり zItems をそのまま使う。
  const selItems: MenuItem[] = [
    ...(ctx.selected.has(targetId)
      ? [{ label: "選択範囲にフォーカス", onClick: () => a.focusSelection() }]
      : []),
    ...(ctx.selected.has(targetId) && ctx.selected.size >= 2
      ? [
          { label: "選択カードを整列 ...", onClick: () => a.openSubmenu(ctx.alignItems) },
          { label: "選択カードをまとめて ...", onClick: () => a.openSubmenu(ctx.bulkItems) },
        ]
      : []),
  ];
  const zOrderItems: MenuItem[] = [
    { label: "最前面へ", onClick: () => a.bringToFront(targetId) },
    { label: "最背面へ", onClick: () => a.sendToBack(targetId) },
  ];
  const zItems: MenuItem[] = [...selItems, ...zOrderItems];
  const multi = ctx.selected.has(targetId) && ctx.selected.size >= 2;
  // v1.3.7 C: 複数選択時はインラインの削除を出さず「選択カードをまとめて ...」サブ
  // メニューに一本化（重複排除。通常カードと同じ扱いをリンクカードにも横展開）。
  // 単独時は単体削除に Delete を併記。スプレッドで使う（multi のとき空配列）。
  const deleteItems = (single: MenuItem): MenuItem[] =>
    multi ? [] : [{ ...single, shortcut: "Delete" }];
  // Project object: navigate / rename / remove reference.
  if (obj?.project_ref) {
    return [
      { label: `「${obj.label}」`, onClick: () => {}, header: true },
      { label: "開く（プロジェクトへ移動）", onClick: () => a.openObject(targetId) },
      // v1.8.8: フォルダ整理で移動・改名したプロジェクトへ繋ぎ直す（参照は絶対パス）。
      {
        label: "リンクし直す...",
        hint: "参照先プロジェクトが見つからない（フォルダの移動・リネーム）ときに、正しいTexoSプロジェクトのフォルダを選んで繋ぎ直します。元のリンク先の親フォルダが既定で開きます。",
        onClick: () => a.relinkProject(targetId, obj.project_ref!),
      },
      ...zItems,
      {
        label: "表示名を変更...",
        onClick: () => a.renameObject(targetId, obj.label),
      },
      ...deleteItems({
        label: "削除（参照のみ・フォルダは残る）",
        danger: true,
        onClick: () => a.deleteObject(targetId),
      }),
    ];
  }
  // URL link object
  if (obj?.url_ref) {
    return [
      { label: `「${obj.label}」`, onClick: () => {}, header: true },
      {
        label: "リンクを開く",
        onClick: () =>
          invoke("open_with_default", { path: obj.url_ref! }).catch(() => {}),
      },
      {
        label: "アプリを選択して開く...",
        onClick: () =>
          invoke("open_url_with_chooser", { url: obj.url_ref! }).catch(() => {}),
      },
      { label: "URLを変更...", onClick: () => a.changeUrl(targetId, obj.url_ref!) },
      // v1.7 P2: URLカードの仮身昇格（更新マークと取得系譜・計画 §3 P2）。
      // 確認は「取得→比較→破棄」で実身を作らない（CAS肥大対策 §7-3）。
      {
        label: "更新を確認",
        hint: "ページを取得して、取得済みの実身と内容を比べます（実身は作りません）。変化があればこのカードに更新マークが付きます。web_fetch などで一度実身化してから使えます。",
        onClick: () => a.checkUrlUpdate(targetId),
      },
      {
        label: "再取得（新しい実身を作る）",
        hint: "ページを取得して新しい実身カードを作り、取得系譜をそちらへ更新します（前の実身は残ります）。まだ取得していないURLでは初回の取得になります。",
        onClick: () => a.refetchUrl(targetId),
      },
      ...zItems,
      { label: obj.memo ? "コメントを編集..." : "コメントを追加...", onClick: () => a.setMemo(targetId, obj.memo ?? "") },
      { label: "表示名を変更...", onClick: () => a.renameObject(targetId, obj.label) },
      ...deleteItems({ label: "削除", danger: true, onClick: () => a.deleteObject(targetId) }),
    ];
  }
  // v1.4 オートフロー: ドロップポイント（パイプラインのデータ入口）
  if (obj && obj.kind === "drop") {
    return [
      { label: `「${obj.label}」`, onClick: () => {}, header: true },
      { label: "ファイルを選んで投入（→自動実行）...", onClick: () => a.feedDrop(targetId) },
      { label: "▶ 下流のフローを実行", onClick: () => a.runDrop(targetId) },
      { label: "つながりを選択", hint: "関係矢印でつながったカード全体を選択します（Alt+クリックと同じ）。", onClick: () => a.selectConnected(targetId) },
      ...zItems,
      { label: obj.memo ? "コメントを編集..." : "コメントを追加...", onClick: () => a.setMemo(targetId, obj.memo ?? "") },
      { label: "表示名を変更...", onClick: () => a.renameObject(targetId, obj.label) },
      ...deleteItems({ label: "削除", danger: true, onClick: () => a.deleteObject(targetId) }),
    ];
  }
  // v1.3.11 ランチャーカード（一般プログラム/ターミナルの起動）。filter_ref を持つため
  // フィルタ判定より先に分岐する。
  if (obj && obj.kind === "launcher") {
    return [
      { label: `「${obj.label}」`, onClick: () => {}, header: true },
      { label: "▶ 起動", onClick: () => a.runLauncher(targetId) },
      { label: "つながりを選択", hint: "関係矢印でつながったカード全体を選択します（Alt+クリックと同じ）。", onClick: () => a.selectConnected(targetId) },
      {
        label: "設定を編集...",
        hint: "登録プログラムのパスや引数（JSON）を編集します。",
        onClick: () => a.editFilter(targetId, obj.filter_ref ?? "{}"),
      },
      { label: "ライブラリに登録...", onClick: () => a.saveLauncherToLibrary(targetId) },
      ...zItems,
      { label: obj.memo ? "コメントを編集..." : "コメントを追加...", onClick: () => a.setMemo(targetId, obj.memo ?? "") },
      { label: "表示名を変更...", onClick: () => a.renameObject(targetId, obj.label) },
      ...deleteItems({ label: "削除", danger: true, onClick: () => a.deleteObject(targetId) }),
    ];
  }
  // v1.4 オートフロー: フィルタカード（パイプラインの処理ノード）
  if (obj && (obj.kind === "filter" || obj.filter_ref)) {
    // v1.5.5 検証修正#2: op カード（トリガ/タイマ/ウォッチャ）もこの分岐に入る（filter_ref
    // を持つ）が、「運用前評価」の起点はフィルタカードと OUT カード（§6.2）に限る。
    // 稼働スイッチ: タイマ/ウォッチャは paused トグルをメニューにも出す（面のボタンと同じ）。
    // v1.5.6 WS-M M1: IN/OUT バーチャルカード＝データレーンの住人。「溶解」を出し、
    // IN には実行系（▶）を出さない（OUT の▶=さかのぼり pull 実行は出す）。
    const { opKind, opSched, opPaused } = ((): {
      opKind: string | null;
      opSched: boolean;
      opPaused: boolean;
    } => {
      try {
        const s = JSON.parse(obj.filter_ref ?? "{}");
        return {
          opKind: typeof s.op === "string" ? s.op : null,
          opSched: s.op === "timer" || s.op === "watch" || s.op === "voice",
          opPaused: s.paused === true,
        };
      } catch {
        return { opKind: null, opSched: false, opPaused: false };
      }
    })();
    const canEvaluate = opKind === null || opKind === "out";
    // v1.8.7 途中出力スイッチの対象＝出力を「作る」カード（op・シェル・素通し系は対象外）。
    const emitState = ((): { eligible: boolean; on: boolean } => {
      if (opKind !== null) return { eligible: false, on: false };
      try {
        const s = JSON.parse(obj.filter_ref ?? "{}");
        const passthru = ["select", "tap", "ask", "loop", "import_new", "speak", "voice_send"];
        const eligible = typeof s.shell !== "string" && !passthru.includes(s.builtin);
        return { eligible, on: s.emit_mid === "on" };
      } catch {
        return { eligible: false, on: false };
      }
    })();
    return [
      { label: `「${obj.label}」`, onClick: () => {}, header: true },
      // v1.10: 音声カードは話しかけて発火する（▶実行の対象ではない）。
      ...(opKind !== "in" && opKind !== "voice"
        ? [{ label: "▶ フローを実行", onClick: () => a.runFlow(targetId) }]
        : []),
      ...(opSched
        ? [
            {
              label: opPaused ? "稼働を開始" : "一時停止",
              hint: opPaused
                ? "自動発火を開始します（タイマは今から間隔を数え、ウォッチャは今の状態を基準に監視します）。"
                : "自動発火を止めます。フローの構成中の誤発火を防げます（手動の実行は可能なまま）。",
              onClick: () => a.toggleOpPause(targetId),
            },
          ]
        : []),
      ...(opKind === "voice"
        ? [
            {
              label: "発話の受け皿カードを置く",
              hint: "発話の中身が書き出されるファイル（設定の「発話の書き出し先」・既定 音声/発話.txt）のカードを右隣に置きます。既にあればそれを使います。フローの入力へはこのカードから矢印を引きます。",
              onClick: () => a.placeVoiceInbox(targetId),
            },
          ]
        : []),
      // v1.5.5 WS-P2 B（オペ層 §6.2）: 実行せず、このカードから上流に pull で到達する範囲を
      // 静的検査し「<カード名>の評価.md」レポートカードを出す（循環・型不一致・依存未解決 等）。
      ...(canEvaluate
        ? [
            {
              label: "運用前評価（実行せず検査）",
              hint: "このカードから上流へつながる範囲を実行せずに検査し、循環・型不一致・依存未解決などをレポートカードにまとめます（別のフローの入力にも使えます）。",
              onClick: () => a.evaluateFlow(targetId),
            },
          ]
        : []),
      // v1.8.7 途中出力スイッチ: 連結したまま、この段の出力もキャンバスへ出す（カード単位）。
      ...(emitState.eligible
        ? [
            {
              label: (emitState.on ? "✓ " : "　") + "途中の出力もキャンバスに出す",
              hint: "オンにすると、このカードがパイプラインの途中で実行されたときも、単体で▶実行したときと同じ規則（出力名・連番・出力フォルダの設定）で結果をキャンバスへ出します。下流へは従来どおり流れます。連番を設定しておくと試行ごとに履歴が残り、固定名なら上書きになります。",
              onClick: () => a.toggleEmitMid(targetId, obj.filter_ref ?? "{}"),
            },
          ]
        : []),
      // v1.8.7 実行トレース: 直近の実行でこのカードが何を受け取り何を出したか。
      {
        label: "実行ログを見る",
        hint: "直近の実行で、このカードが受け取った入力・出した結果・エラー・実行したコマンドを表示します。デバッグモードがオンなら中身（テキスト先頭4KB）や stderr も見られます。",
        onClick: () => a.showTrace(targetId, obj.label),
      },
      ...(opKind === "in" || opKind === "out"
        ? [
            {
              label: "このカードを溶解",
              hint: "つながっているフロー矢印を直結に繋ぎ変えて、このカードを取り除きます（足場を畳む操作）。",
              onClick: () => a.dissolveOp(targetId),
            },
          ]
        : []),
      { label: "つながりを選択", hint: "関係矢印でつながったカード全体を選択します（Alt+クリックと同じ）。", onClick: () => a.selectConnected(targetId) },
      {
        // 外部プログラムは設定ダイアログ、内蔵フィルタはJSON編集（App側で分岐）
        label: "フィルタ設定を編集...",
        onClick: () => a.editFilter(targetId, obj.filter_ref ?? "{}"),
      },
      // v1.5.3 WS-P1（オペ層 §5.4.3 第1段）: 入力の並べ替え（attrs.port を書く）。
      {
        label: "入力の順序 ...",
        hint: "このカードへ入る矢印の順番を並べ替えます（{in2} 等の位置指定・セレクタの採用順に効きます）。",
        onClick: () => a.inputOrder(targetId, obj.label),
      },
      // v1.5: 設定済みフィルタに名前を付けてプロジェクト横断で再利用
      { label: "ライブラリに登録...", onClick: () => a.saveFilterToLibrary(targetId) },
      ...zItems,
      { label: obj.memo ? "コメントを編集..." : "コメントを追加...", onClick: () => a.setMemo(targetId, obj.memo ?? "") },
      { label: "表示名を変更...", onClick: () => a.renameObject(targetId, obj.label) },
      ...deleteItems({ label: "削除", danger: true, onClick: () => a.deleteObject(targetId) }),
    ];
  }
  // Folder link object (リンクフォルダ)
  if (obj?.folder_ref) {
    return [
      { label: `「${obj.label}」`, onClick: () => {}, header: true },
      {
        label: "フォルダを開く",
        onClick: () =>
          invoke("open_with_default", { path: obj.folder_ref! }).catch(() => {}),
      },
      {
        label: "エクスプローラーで表示",
        onClick: () =>
          invoke("reveal_in_dir", { path: obj.folder_ref! }).catch(() => {}),
      },
      // v1.3.11 #12: リンク切れ（リネーム/移動）したフォルダを繋ぎ直す。
      {
        label: "リンクし直す...",
        hint: "参照先フォルダが見つからない（リネーム・移動）ときに、正しいフォルダを選んで繋ぎ直します。元のリンク先の親フォルダが既定で開きます。",
        onClick: () => a.relinkFolder(targetId, obj.folder_ref!),
      },
      ...zItems,
      { label: obj.memo ? "コメントを編集..." : "コメントを追加...", onClick: () => a.setMemo(targetId, obj.memo ?? "") },
      { label: "表示名を変更...", onClick: () => a.renameObject(targetId, obj.label) },
      ...deleteItems({
        label: "削除（参照のみ・フォルダは残る）",
        danger: true,
        onClick: () => a.deleteObject(targetId),
      }),
    ];
  }
  const committed = !!obj?.committed_path;
  // v1.3.6: 内部実身（外部の戻り先が無い実身）。仮身に戻す／実身化し直すは出さない
  // （戻り先が無く、実行すると編集を捨てるだけ＝危険）。その場取り込みもこれに含む。
  const internalReal = !!obj && isInternalReal(obj);
  // v1.5.12: 「特別 ...」サブメニューを廃止（v1.3.6 変更③の退避を解消）。
  // クリップボードにコピーは常用に昇格してトップへ（ファイルペースト対応で双方向が揃った）。
  // 危険な2操作（実身化し直す・仮身に戻す）は「その他の機能 ...」末尾へ退避。
  // v1.4.x ③: 安全だが低頻度の操作を「その他の機能 ...」へ集約してメニューを短くする
  // （よく使う「開く・編集」「実身⇔仮身」「表示名」「削除」をトップに残す）。
  const otherItems: MenuItem[] = compact([
    {
      label: "アプリを選択して開く／編集...",
      onClick: () => a.openWith(targetId),
    },
    ...(obj?.mime_type.startsWith("image/") && !multi
      ? [
          {
            label: "クリップボードに画像をコピー",
            hint: "この画像をビットマップとしてOSのクリップボードへ。ペイント等の画像アプリに直接貼り付けられます（Ctrl+C はファイルとしてのコピー）。",
            onClick: () => a.copyImage(targetId),
          },
        ]
      : []),
    {
      label: "一時的に閲覧",
      hint: "プロジェクトに保存せず、一時コピーで中身を確認します。閉じるとコピーは破棄されます。",
      onClick: () => a.viewTemp(targetId),
    },
    ...zOrderItems,
    ...(!committed && obj?.origin_path
      ? [
          {
            // v1.3.11 #1: 借用元がTexoSプロジェクト内なら、そのプロジェクトを開く。
            label: "借用元のプロジェクトを開く",
            hint: "借用元のファイルがTexoSプロジェクト内にあれば、そのプロジェクトに切り替えます。プロジェクトでなければ借用元フォルダを開きます。",
            onClick: () => a.openOriginProject(obj.origin_path!),
          },
          {
            label: "借用元のフォルダで表示",
            onClick: () => {
              invoke("reveal_in_dir", { path: obj.origin_path! }).catch(() => {});
            },
          },
        ]
      : []),
    ...(committed
      ? [
          {
            label: "フォルダで表示",
            onClick: () => {
              if (obj?.committed_path)
                invoke("reveal_in_dir", { path: obj.committed_path });
            },
          },
        ]
      : []),
    ...(!committed
      ? [
          {
            label: "実身化（フォルダで表示）",
            hint: "このカードの内容をプロジェクトに保存して実身（実体）にし、保存先フォルダを開きます。",
            onClick: () => a.commitReveal(targetId),
          },
        ]
      : []),
    ...(committed
      ? [
          {
            label: "実ファイル名の変更...",
            hint: "このカードの実体ファイルを改名します（連番 (2) を消す等）。この実身を指す仮身は自動で追従します。",
            onClick: () => a.renameReal(targetId, obj?.label ?? ""),
          },
        ]
      : []),
    // v1.4.12: 任意カードにコメント（メモ）。ホバー時にツールチップで表示される。
    ...(!multi
      ? [
          {
            label: obj?.memo ? "コメントを編集..." : "コメントを追加...",
            hint: "このカードに自由なメモを付けます。カードにマウスを乗せるとツールチップとして表示されます。",
            onClick: () => a.setMemo(targetId, obj?.memo ?? ""),
          },
        ]
      : []),
    // v1.5.12: 旧「特別 ...」の危険な2操作はここへ退避（メニュー廃止に伴う移設）。
    // 「仮身に戻す」は origin を指す実身（外部取り込み／フォーク由来）だけに出す＝編集破棄の戻し操作。
    ...(committed && !internalReal
      ? [
          {
            label: "実身化し直す",
            hint: "現在の編集を破棄し、取り込み時点の内容で実身化し直します。",
            onClick: () => a.recommit(targetId),
          },
          {
            label: "仮身に戻す",
            hint: "プロジェクト内の実体を消し、元ファイルへの参照（仮身）に戻します。編集内容は破棄されます。",
            danger: true,
            onClick: () => a.uncommit(targetId),
          },
        ]
      : []),
  ]);
  // v1.3.4: 用語を実身/仮身に統一し、グループを区切り線で分ける。
  // 説明は label から外してツールチップ(hint)へ。compact() で空グループの線を畳む。
  return compact([
    { label: `「${obj?.label ?? ""}」`, onClick: () => {}, header: true },
    // v1.3.9 ①: 閲覧をメニュー先頭に（＝ダブルクリックと同じ非破壊の覗き）。
    {
      label: "閲覧",
      hint: "中身を読み取り専用で表示します（実身化しません）。インラインで表示できない種別は一時コピーで開き、閉じると破棄されます。",
      onClick: () => a.view(targetId),
    },
    // v1.3.1: 窓の先を喪失した仮身 → CASのスナップショットから復活。
    ...(obj && lostOf(obj) === "cas"
      ? [
          {
            label: "取り込み時点の内容を復活",
            hint: "失われた窓の先を、CASに残るスナップショットから実身化して表示します。",
            onClick: () => a.commitReveal(targetId),
          },
        ]
      : []),
    // v1.3.9 問題点2: 実体が失われた実身 → 正しいファイルを選び直す／無ければCAS復元。
    ...(obj && committed && lostRealOf(obj)
      ? [
          {
            label: "実ファイルを再リンク...",
            hint: "この実身の実体ファイルが見つかりません（リネーム・フォルダ移動など）。移動先の正しいファイルを選んで繋ぎ直します。",
            onClick: () => a.relink(targetId),
          },
          {
            label: "CASから復元",
            hint: "正しいファイルが見つからない場合に、取り込み時点のスナップショット（CAS）から実体を書き出して復元します。",
            onClick: () => a.restoreFromCas(targetId),
          },
        ]
      : []),
    DIV,
    // ── 開く・編集系（よく使う）──
    {
      label: "既定のアプリで開く／編集",
      onClick: () => a.openDefault(targetId),
    },
    ...(obj && isTextMime(obj.mime_type, obj.ext)
      ? [
          {
            label: "キャンバスで編集（テキスト）",
            onClick: () => a.editInCanvas(targetId),
          },
        ]
      : []),
    ...(obj?.mime_type.startsWith("image/")
      ? [
          {
            label: ctx.expanded.has(targetId) ? "プレビューを閉じる" : "キャンバスでプレビュー",
            onClick: () =>
              ctx.expanded.has(targetId)
                ? a.collapse(targetId)
                : a.expandView(targetId),
          },
        ]
      : []),
    ...(obj?.mime_type.startsWith("audio/")
      ? [
          {
            label: ctx.expanded.has(targetId) ? "再生を閉じる" : "キャンバスで再生",
            onClick: () =>
              ctx.expanded.has(targetId)
                ? a.collapse(targetId)
                : a.expandView(targetId),
          },
        ]
      : []),
    ...(obj &&
    (obj.mime_type.startsWith("video/") ||
      obj.mime_type === "application/pdf" ||
      (obj.ext ?? "").toLowerCase() === "pdf")
      ? [
          {
            label: ctx.expanded.has(targetId)
              ? "プレビューを閉じる"
              : obj.mime_type.startsWith("video/")
              ? "キャンバスで再生（動画）"
              : "キャンバスでプレビュー（PDF）",
            onClick: () =>
              ctx.expanded.has(targetId)
                ? a.collapse(targetId)
                : a.expandView(targetId),
          },
        ]
      : []),
    // v1.3.11 #13: オフィス系（docx/表計算/プレゼン）の読取専用プレビュー。
    ...(obj &&
    ["docx", "xlsx", "xls", "ods", "csv", "tsv", "pptx", "ppt", "doc", "odt", "odp"].includes(
      (obj.ext ?? "").toLowerCase()
    )
      ? [
          {
            label: ctx.expanded.has(targetId)
              ? "プレビューを閉じる"
              : "キャンバスでプレビュー",
            onClick: () =>
              ctx.expanded.has(targetId)
                ? a.collapse(targetId)
                : a.expandView(targetId),
          },
        ]
      : []),
    DIV,
    // ── 選択系 ──
    // v1.4.12: つながり（関係矢印の連結成分）をまるごと選択。Alt+クリックと同じ。
    { label: "つながりを選択", hint: "このカードと関係矢印でつながったカード全体を選択します（Alt+クリックと同じ）。", onClick: () => a.selectConnected(targetId) },
    // ── 一括（選択があるときだけ）──
    ...selItems,
    DIV,
    // ── 実身⇔仮身系 ──
    // v1.3.6 変更②: 仮身 →「実身にする」。指す内容を独立した内部実身にする
    // （元ファイルから独立。以後は仮身に戻す対象外）。「実身化（フォルダで表示）」は
    // v1.4.x ③ で「その他の機能」へ移動。
    ...(!committed
      ? [
          {
            label: "実身にする",
            hint: "この仮身が指す内容のコピーをプロジェクト内に確定し、独立した実身にします。元ファイルとの縁は切れ、以後この実身を編集できます。",
            onClick: () => a.makeReal(targetId),
          },
        ]
      : []),
    // v1.3.10「仮身を作成」: 常に「このカード自身」を指す窓を作る（window_of=このカードのid）。
    //   実身 → その実身を指す仮身。 仮身 → その仮身を指す仮身（仮身の仮身・チェーン）。
    //   実身を編集・リネームすると追従する（生きた窓）。「特別→仮身を複製」は廃止（窓対象を
    //   コピーして元を指す②の動作は混乱するため）。
    {
      label: "仮身を作成",
      hint: committed
        ? "この実身を指す仮身を作ります。実身を編集・リネームすると、この仮身にも反映されます（生きた窓）。"
        : "この仮身を指す仮身（仮身の仮身）を作ります。元の仮身が指す実身に追従します。",
      onClick: () => a.duplicate(targetId),
    },
    // v1.5.12: 「特別 ...」を廃止し、常用に昇格した「クリップボードにコピー」をこの位置へ。
    // ファイルペースト取り込み（Ctrl+V）の対＝OSとの双方向がトップメニューで揃う。
    ...(!multi
      ? [
          {
            label: "クリップボードにコピー",
            hint: "このカードをファイルとしてOSのクリップボードへ。Explorerや他アプリ、キャンバスの Ctrl+V に貼り付けられます。未保存の仮身は自動で実身化されます。",
            shortcut: "Ctrl+C",
            onClick: () => a.copyFiles([targetId]),
          },
        ]
      : []),
    DIV,
    // ── メタ操作 ──
    // v1.3.10 補完: 表示名はトップに残す（実ファイル名の変更は v1.4.x ③ で「その他の機能」へ）。
    {
      label: "表示名を変更...",
      hint: committed
        ? "カードの表示名だけを変えます（実ファイル名は変わりません）。"
        : undefined,
      onClick: () => a.renameObject(targetId, obj?.label ?? ""),
    },
    // v1.4.x ③: 安全だが低頻度の操作をまとめて「その他の機能 ...」へ退避（項目削減）。
    ...(otherItems.length
      ? [{ label: "その他の機能 ...", onClick: () => a.openSubmenu(otherItems) }]
      : []),
    // 複数選択時の削除も「まとめて ...」サブメニュー側に集約（重複排除）。
    ...(!multi
      ? [{ label: "削除", danger: true, shortcut: "Delete", onClick: () => a.requestDelete(targetId) }]
      : []),
  ]);
}

// v1.3-②③: shape menu (shapes sit behind cards)
export function buildShapeMenu(
  shapeId: string,
  sh: ShapeInfo | undefined,
  // v1.3.7: 図形の上に「まだ選択されていない」カード/コメントがあるか。
  // 普通クリックは図形＋上のカードをまとめて選択するので、その流れで開いた
  // メニューでは全選択済み → 本項目は冗長になる。Shift+クリックで図形だけ選んだ
  // 等、未選択カードが残る時だけ「上のカードをまとめて選択」を出す。
  hasUnselectedAbove: boolean,
  // v1.4.x: 図形に乗っているカード/コメントが2枚以上あるか（格子整列が意味を持つ条件）。
  canArrangeAbove: boolean,
  a: MenuActions,
  /** 線でほかの図形とつながっているか。 */
  connected = false
): MenuItem[] {
  const preset = presetOf(sh?.kind ?? "rect");
  const kindName = preset.name;
  const st = parseStroke(sh?.stroke);
  const setStroke = (patch: Partial<typeof st>) =>
    a.shapeForm(shapeId, { stroke: JSON.stringify({ ...st, ...patch }) });
  return [
    { label: `図形「${sh?.label || kindName}」`, onClick: () => {}, header: true },
    // 図形の表現力 段階1 §3・§7。
    {
      label: "中を編集",
      shortcut: "ダブルクリック",
      hint: "図形の中に文字を書きます。Esc か図形の外をクリックで終わります。",
      onClick: () => a.shapeEdit(shapeId),
    },
    {
      label: "形を変更 ...",
      hint: "色・中身・乗っているカードはそのままで、形だけを変えます。",
      onClick: () =>
        a.openSubmenu([
          { label: "基本の形", onClick: () => {}, header: true },
          ...presetMenuItems("basic", (k) => a.shapeForm(shapeId, { kind: k }), sh?.kind),
          { label: "フローチャート", onClick: () => {}, header: true },
          ...presetMenuItems("flow", (k) => a.shapeForm(shapeId, { kind: k }), sh?.kind),
        ]),
    },
    {
      label: "線 ...",
      hint: "枠の線の色・太さ・種類を変えます。「自動」は塗りの色に合わせた線です。",
      onClick: () =>
        a.openSubmenu([
          { label: "線の色", onClick: () => {}, header: true },
          { label: (st.color === null ? "✓ " : "　") + "自動（塗りに合わせる）", onClick: () => setStroke({ color: null }) },
          ...STROKE_COLORS.map(([name, hex]) => ({
            label: (st.color === hex ? "✓ " : "　") + name,
            swatch: hex,
            onClick: () => setStroke({ color: hex }),
          })),
          { label: "太さ", onClick: () => {}, header: true },
          ...([["細い", 1], ["ふつう", 1.5], ["太い", 3], ["とても太い", 5]] as [string, number][]).map(([name, wd]) => ({
            label: ((st.width ?? preset.strokeWidth ?? 1.5) === wd ? "✓ " : "　") + name,
            onClick: () => setStroke({ width: wd }),
          })),
          { label: "種類", onClick: () => {}, header: true },
          ...([["実線", "solid"], ["破線", "dash"], ["点線", "dot"]] as [string, "solid" | "dash" | "dot"][]).map(([name, dash]) => ({
            label: (st.dash === dash ? "✓ " : "　") + name,
            onClick: () => setStroke({ dash }),
          })),
          DIV,
          { label: "線を最初の設定に戻す", onClick: () => a.shapeForm(shapeId, { stroke: null }) },
        ]),
    },
    ...(hasUnselectedAbove
      ? [{ label: "上のカードをまとめて選択", onClick: () => a.shapeClickSelect(shapeId) }]
      : []),
    ...(connected
      ? [{
          label: "つながっているものを選択",
          shortcut: "もう一度クリック",
          hint: "線でつながった図形と線をまとめて選びます。まとめて動かしたり、大きさを変えたりできます。",
          onClick: () => a.selectShapeConnected(shapeId),
        }]
      : []),
    ...(canArrangeAbove
      ? [
          { label: "上のカードを格子状に整列", onClick: () => a.shapeAlignGrid(shapeId) },
          {
            label: "重なりを解消して配置",
            hint: "上のカードの位置関係はそのままに、重なりだけ解消して格子に置き直し、図形を結果にフィットさせます。",
            onClick: () => a.shapeArrangeKeep(shapeId),
          },
        ]
      : []),
    {
      label: "色を変更 ...",
      onClick: () =>
        a.openSubmenu(
          SHAPE_COLORS.map(([name, hex]) => ({
            label: name,
            onClick: () => a.shapeStyle(shapeId, hex, sh?.opacity ?? 0.2),
          }))
        ),
    },
    {
      label: "濃さを変更 ...",
      onClick: () =>
        a.openSubmenu(
          [
            ["薄く", 0.12],
            ["標準", 0.2],
            ["濃く", 0.38],
          ].map(([name, op]) => ({
            label: name as string,
            onClick: () => a.shapeStyle(shapeId, sh?.fill ?? "#4a90d9", op as number),
          }))
        ),
    },
    ...(preset.rotatable
      ? [
          {
            label: "向きを変更 ...",
            onClick: () =>
              a.openSubmenu(
                [0, 45, 90, 135, 180, 225, 270, 315].map((deg) => ({
                  label: `${deg}°`,
                  onClick: () => a.shapeRotate(shapeId, deg),
                }))
              ),
          },
        ]
      : []),
    // v1.4.29 ③: 拡縮コマンド（拡大/縮小）は廃止し、「選択範囲にフィット」に一本化。
    // 選択中のカード・コメントを囲む大きさに図形を合わせる（「選択を図形で囲む」と同じ
    // 範囲計算）。ハンドルがカードの下に隠れて掴めなくても、メニューから畳み直せる。
    {
      label: "選択範囲にフィット",
      hint: "選択中のカード・コメントを囲む大きさに図形を合わせます（選択が無ければ図形の上のカードに合わせます）。",
      onClick: () => a.shapeFitToCards(shapeId),
    },
    // v1.5.6 WS-M M1（§8.1）: モジュール境界＝図形＋ロック。
    // メンバーシップは**ロックした瞬間のスナップショット（所属）**— 図形のリサイズや
    // Shift 移動では変わらない。解除すると所属は消え、ゆるいグループ（動的包含）に戻る。
    {
      label: (sh?.locked ? "✓ " : "　") + "メンバーをロック",
      hint: "いま上に乗っているカードをメンバーとして固定します。ロック中は外へのドラッグ・削除ができません（外から入れると警告付きでメンバーに追加）。解除すると固定も解けます。",
      onClick: () => a.shapeToggleLock(shapeId, !(sh?.locked ?? false)),
    },
    ...(sh?.locked && sh.members.length
      ? [
          {
            label: `メンバーを選択（${sh.members.length}枚）`,
            hint: "ロック時に固定したメンバーを ID で選択します。図形のリサイズなどで見た目の外に出てしまったメンバーも、ここから回収できます。",
            onClick: () => a.selectShapeMembers(shapeId),
          },
        ]
      : []),
    {
      label: "モジュール化（境界に IN/OUT を挿入）",
      hint: "図形の境界をまたぐフロー矢印の位置に IN/OUT カードを自動で挟み、入口と出口を実体化します。またぐ矢印が無ければ何もしません。",
      onClick: () => a.modularizeShape(shapeId),
    },
    // v1.5.8 WS-M M2（§10.1）: ロック済みメンバーを名前付きモジュールとして個人ライブラリへ。
    {
      label: "ライブラリに登録（モジュール）...",
      hint: "ロックしたメンバー（カード・矢印・設定・データの実身コピー）を名前を付けて個人ライブラリに保存します。展開は「カードを置く → 自分の部品」から（どのプロジェクトでも使えます）。",
      onClick: () => a.saveModuleToLibrary(shapeId),
    },
    { label: "名前を変更...", onClick: () => a.shapeLabel(shapeId, sh?.label ?? "") },
    { label: "最前面へ（図形内）", onClick: () => a.shapeZ(shapeId, true) },
    { label: "最背面へ（図形内）", onClick: () => a.shapeZ(shapeId, false) },
    { label: "図形を削除", shortcut: "Delete", hint: "つながった線も一緒に消えます。Ctrl+Z で戻せます。", danger: true, onClick: () => a.shapeDelete(shapeId) },
  ];
}

interface CanvasMenuCtx {
  selectionCount: number;
  /// v1.3.5: 選択中のコメント(付箋)数。整列・フォーカスはカード＋コメントで判定。
  noteCount: number;
  /** 選択中の図形の数（線も含む）。 */
  shapeCount: number;
  theme: string;
  alignItems: MenuItem[];
  bulkItems: MenuItem[];
  /// v1.5: ライブラリ登録済みフィルタ名（「ユーザーのフィルタ」として列挙）
  library: string[];
  /// v1.3.11: ライブラリ登録済みランチャー名（「ユーザーのランチャー」として列挙）
  launcherLibrary: string[];
  /// v1.5.8 WS-M M2: ライブラリ登録済みモジュール名（「ユーザーのモジュール」として列挙）
  moduleLibrary: string[];
  /// v1.4.9: dshow 音声デバイス名（「マイク録音」プリセットの選択肢）。
  audioDevices: string[];
  /// v1.3.4: メニュー説明ツールチップの現在のオン/オフ（トグル表示用）。
  menuHints: boolean;
  /// v1.4.29: カード説明ツールチップの現在のオン/オフ（トグル表示用）。
  cardHints: boolean;
  /// v1.4.25 ⑤: 図形グリッドスナップの現在のオン/オフ（トグル表示用）。
  shapeSnap: boolean;
  /// v1.5.4 WS-P2: リクエスト矢印（req）の表示オン/オフ（トグル表示用）。
  showReqArrows: boolean;
  /// v1.8.7: デバッグモード（実行ログの詳細記録）のオン/オフ（トグル表示用）。
  debugTrace: boolean;
  /// v1.11: MCP 接続（AIエージェントからの操作口）のオン/オフ（トグル表示用）。
  mcpEnabled: boolean;
}

// v1.4.16: UIカラーの連続比較用サブメニュー。選んでもメニューは閉じず（keepOpen）、
// ✓ を選択中テーマへ付け替えて開き直す。末尾の OK で閉じる。
function themeSubmenu(a: MenuActions, sel: string): MenuItem[] {
  // v1.4.30: グループごとに区切り線を入れて段落表示（基本/中間/配色/パステル/季節/アクセント）。
  return [
    ...THEME_GROUPS.flatMap((group, gi) => [
      ...(gi > 0 ? [DIV] : []),
      ...group.map(([key, name]) => ({
        label: (sel === key ? "✓ " : "　") + name,
        keepOpen: true,
        onClick: () => {
          a.setTheme(key);
          a.openSubmenu(themeSubmenu(a, key));
        },
      })),
    ]),
    DIV,
    { label: "OK（閉じる）", onClick: () => {} },
  ];
}

// v1.4.16: 明るさ・コントラストの連続操作用サブメニュー（keepOpen）。OK で閉じる。
function adjustSubmenu(a: MenuActions): MenuItem[] {
  const item = (
    label: string,
    kind: "brighter" | "darker" | "contrastUp" | "contrastDown" | "reset"
  ): MenuItem => ({ label, keepOpen: true, onClick: () => a.uiAdjust(kind) });
  return [
    item("明るく", "brighter"),
    item("暗く", "darker"),
    item("コントラストを強く", "contrastUp"),
    item("コントラストを弱く", "contrastDown"),
    item("調整をリセット", "reset"),
    DIV,
    { label: "OK（閉じる）", onClick: () => {} },
  ];
}

/// v1.5.12 メニュー再編: ライブラリ登録名の「/」で1段のサブメニューに畳む
/// （例 "画像/標準生成" → 「📁 画像 ▸ 標準生成」）。"/" の無い名前は従来どおり平置き。
/// 並びはグループが先・平置きが後（それぞれ登録リストの順＝名前順）。
/// onClick に渡すのは常に登録名そのもの（フルネーム）＝ライブラリ側の挙動は変わらない。
function groupBySlash(
  entries: {
    name: string;
    hint?: string;
    pick: (name: string) => void;
    /** v1.5.12: 右クリック＝名前の編集メニュー（onAltClick に配線）。 */
    alt?: (name: string) => void;
  }[],
  openSubmenu: (items: MenuItem[]) => void
): MenuItem[] {
  const groups = new Map<string, MenuItem[]>();
  const flat: MenuItem[] = [];
  for (const e of entries) {
    const i = e.name.indexOf("/");
    const item = (display: string): MenuItem => ({
      label: display,
      hint: e.hint,
      onClick: () => e.pick(e.name),
      onAltClick: e.alt ? () => e.alt!(e.name) : undefined,
    });
    // 先頭・末尾の "/" はグループ扱いしない（"a/" や "/b" は平置きのまま）。
    if (i > 0 && i < e.name.length - 1) {
      const g = e.name.slice(0, i).trim();
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(item(e.name.slice(i + 1).trim()));
    } else {
      flat.push(item(e.name));
    }
  }
  const folded: MenuItem[] = [...groups.entries()].map(([g, items]) => ({
    label: `${g} ...`,
    icon: "folder",
    onClick: () => openSubmenu(items),
  }));
  return [...folded, ...flat];
}

// ---------------------------------------------------------------------------
// メニュー再編（2026-07-12）: キャンバスメニューと矢印引き出しメニューの対称化。
// 「新規ファイルを作成」「自動化カードを追加」を共有ビルダーに切り出し、両メニューが
// 同じ名称・同じ構造で出す。位置（と引き出し元 linkFrom）はアクション側に束縛して渡す。
// ---------------------------------------------------------------------------

/// 「新規ファイルを作成」の定番型。空のまま正式なファイルになるテキスト系に限る
/// （docx 等の空だと壊れるバイナリ容器は OS ダイアログ項目が受け皿）。
export const NEW_FILE_TYPES: [string, string][] = [
  ["テキスト", "txt"],
  ["Markdown", "md"],
  ["CSV（表データ）", "csv"],
  ["JSON", "json"],
  ["HTML", "html"],
];

/// Windows の「新規作成」メニュー方式: 型（拡張子）を選び、名前を付けて空の仮身カードを作る。
/// 名前欄は名前部分のみ（拡張子は自動で付く）・空欄なら「新規.拡張子」。
/// 表示名「名前.拡張子」＝実ファイル名の予約（コミット時にその名で書き出し）。
export function buildNewFileSub(a: {
  pick: (ext: string) => void;
  otherExt: () => void;
  osDialog: () => void;
}): MenuItem[] {
  return [
    ...NEW_FILE_TYPES.map(([name, ext]) => ({
      label: `${name}（.${ext}）`,
      hint: `名前を付けて空の .${ext} カードをこの場所に作ります（名前欄は名前のみ・.${ext} は自動で付きます。空欄なら「新規.${ext}」）。表示名が実ファイル名の予約になります。`,
      onClick: () => a.pick(ext),
    })),
    {
      label: "その他の拡張子...",
      hint: "名前と拡張子を入力して空のカードを作ります（例: py, ps1, yaml）。Office文書などエラーが出る場合は「ファイルブラウザで作成」を使って新規作成をしてください。",
      onClick: () => a.otherExt(),
    },
    DIV,
    {
      label: "ファイルブラウザで作成...",
      hint: "空だと壊れる形式（Office文書の docx 等）向けの従来方式。ファイル選択ダイアログ内の右クリック→新規作成で正式なファイルを作って（または既存ファイルを選んで）取り込みます。",
      onClick: () => a.osDialog(),
    },
  ];
}

export interface AutomationAddCtx {
  library: string[];
  launcherLibrary: string[];
  moduleLibrary: string[];
  audioDevices: string[];
}

/// 「自動化カードを追加」のアクション群。位置は呼び出し側で束縛済み（引き出しメニューは
/// linkFrom も束縛）。manage はライブラリ管理（右クリック名前編集・削除）— 作ることに
/// 特化する引き出しメニューでは渡さない（キャンバスメニュー専用）。
export interface AutomationAddActions {
  openSubmenu: (items: MenuItem[]) => void;
  addLauncher: (builtin: string) => void;
  addFilter: (builtin: string) => void;
  addLibraryLauncher: (name: string) => void;
  addLibraryFilter: (name: string) => void;
  addLibraryModule: (name: string) => void;
  manage?: {
    libAlt: (kind: "launcher" | "filter" | "module", name: string) => void;
    deleteLauncher: (name: string) => void;
    deleteFilter: (name: string) => void;
    deleteModule: (name: string) => void;
  };
}

// v2.0 メニュー再編: 「カードを置く」を **目的別の分類** にした。
// 原則（docs/引き継ぎ_2026-11-11_V2.0移行.md §2-3）:
//   ・分類 → カードの2段まで（分類は8個）。分類名は作り手の用語（ランチャー／フィルタ／
//     オペレーション）ではなく「やりたいこと」。
//   ・並びはデータの流れ（頼む → 集める → 加工する → 仕上げる → 流れを組む）。
//   ・設定（検索エンジンの管理など）はカードの一覧に混ぜない（表示・設定へ）。
//   ・2026-12: 「← 戻る」と先頭の小見出しは App 側（メニューの履歴）が全サブメニューに
//     自動で付ける（戻るは最下段）。ここでは書かない。
//   ・アイコンは分類（この関数の戻り値の8項目）にだけ付ける。中のカード項目には付けない。
// 項目の addFilter / addLauncher の引数は従来のまま（置かれるカードは変わらない）。
export function buildAutomationAddSub(ctx: AutomationAddCtx, a: AutomationAddActions): MenuItem[] {
  const open = (items: MenuItem[]) => a.openSubmenu(items);
  const nested = (_parent: () => MenuItem[], items: MenuItem[]) => a.openSubmenu(items);

  // ── AI に頼む ──
  const askAi = (): MenuItem[] => [
    {
      label: "エージェント（声で壁打ち・調べる・カードにまとめる）...",
      hint: "話しかけると AI がすぐ返す壁打ちの相手です。必要なら手元の資料やウェブを調べ、会話のまとめをカードにして次のフローやコンストラクタへ渡せます。",
      onClick: () => a.addFilter("agent"),
    },
    { label: "AI対話（チャットパネル）...", onClick: () => a.addFilter("ai_dialog") },
    { label: "AI変換（一発・MD出力）...", onClick: () => a.addFilter("ai_chat") },
    // v1.12 ④（docs/V1.12_声の窓口と思考役計画.md §6）
    {
      label: "コンストラクタ（依頼からカードフローを組む）...",
      hint:
        "つないだ依頼を読み、AI がカードの設計図を書いて、配線の決まりで検査し、このプロジェクトに並べます。" +
        "音声カードからリクエスト矢印でつなげば「〜するフローを構築して」と話すだけで並びます。",
      onClick: () => a.addFilter("construct"),
    },
  ];

  // ── 調べる・集める（Web と手元の文書）──
  const gather = (): MenuItem[] => [
    {
      label: "Web検索（キーワード→結果一覧）...",
      hint: "検索語（1行=1検索語）で検索し、タイトル・URL・抜粋の一覧を Markdown 1枚にします。検索語はパラメータ欄に書くか、テキストカードや AI の出力を接続します。結果を AI カードに渡せばレポートに、URLカード化に繋げばリンク集になります。初回は検索エンジンの導入から（キャンバス右クリック → 表示・設定 → Web検索エンジンの管理）。",
      onClick: () => a.addFilter("web_search"),
    },
    {
      label: "ページ取得（URL→Markdown実身）...",
      hint: "URLの本文を抽出して Markdown 実身にします（タイトル=カード名）。URLはパラメータ欄に直書きするか、URLを書いたテキストカードを接続します。画像・CSV などの直リンクはそのままの形式で取り込みます。",
      onClick: () => a.addFilter("web_fetch"),
    },
    {
      label: "フィード取得（RSS/Atom→記事カード）...",
      hint: "フィードの記事ごとに「タイトル＋概要＋記事リンク」の Markdown 実身を作ります（1記事=1カード）。再実行すると新着だけを取り込みます（差分取得）。本文が欲しい記事は web_fetch で。",
      onClick: () => a.addFilter("web_feed"),
    },
    {
      label: "ページキャプチャ（URL→PNG実身）...",
      hint: "ページの見た目をそのまま PNG 実身にします（OS 搭載の Edge/Chrome をヘッドレスで使用・同梱しません）。ページ取得が本文（テキスト）、こちらは見た目（画像）。",
      onClick: () => a.addFilter("web_capture"),
    },
    {
      label: "URLカード化（テキスト→リンク）",
      hint: "入力テキストの中の URL を全部拾って、URL リンクカードにします（1 URL = 1カード・出したことのあるリンクは増やしません）。フィード取得と繋ぐと記事のリンク集に。1枚のリンクカードを更新し続けたいときは、フィルタから既存の URL カードへ矢印を引いてください。",
      onClick: () => a.addFilter("to_url"),
    },
    DIV,
    // V1.13 P1 RAG（docs/V1.13_エージェントカード計画.md §5）
    {
      label: "文書の索引（フォルダ→索引）...",
      hint:
        "フォルダの文書（md / txt / PDF / Word など・下の階層まで）や、つないだカードを切り分けて埋め込み、索引にします。" +
        "変わった文書だけ作り直します。埋め込みモデルは Ollama の bge-m3 が既定（`ollama pull bge-m3`）。",
      onClick: () => a.addFilter("rag_index"),
    },
    {
      label: "文書検索（問い→近い箇所）...",
      hint:
        "問いに近い箇所を索引から上位いくつか、出典つきで取り出します。索引カードをつなぐとその索引を使います。" +
        "結果を AI カードにつなげば「手元の資料に基づいて答える」流れになります。",
      onClick: () => a.addFilter("rag_search"),
    },
  ];

  // ── 文章を加工する（抜き出す／まとめる／仕上げる）──
  const text = (): MenuItem[] => [
    { label: "grep（正規表現で行を抽出）...", onClick: () => a.addFilter("text_grep") },
    { label: "置換（正規表現）...", onClick: () => a.addFilter("text_replace") },
    { label: "先頭N行（head）...", onClick: () => a.addFilter("text_head") },
    { label: "末尾N行（tail）...", onClick: () => a.addFilter("text_tail") },
    { label: "並べ替え（sort）", onClick: () => a.addFilter("text_sort") },
    { label: "行数・単語数・文字数（wc）", onClick: () => a.addFilter("text_count") },
    { label: "列の取り出し（cut）...", onClick: () => a.addFilter("text_cut") },
    {
      label: "コードブロック抽出（MD→ソース）...",
      hint: "Markdown のコードフェンス(```)から中身を取り出します。AI出力をコンパイラ等へ渡す前段に。",
      onClick: () => a.addFilter("md_codeblock"),
    },
    DIV,
    {
      label: "連結（cat・複数入力）",
      hint: "接続したすべてのテキストを矢印の接続順に連結します。区切り（改行/空行/---）は設定で。",
      onClick: () => a.addFilter("text_concat"),
    },
    {
      label: "差分（diff・2入力）",
      hint: "2つのテキストの差分を unified 形式で出します。接続順が 入力1=旧・入力2=新。",
      onClick: () => a.addFilter("text_diff"),
    },
    {
      label: "行の横結合（paste・複数入力）",
      hint: "各入力の同じ行番号を区切り文字で横に並べます（TSV/CSV の列組み立て）。",
      onClick: () => a.addFilter("text_paste"),
    },
    DIV,
    { label: "文字コード変換（→UTF-8）", onClick: () => a.addFilter("text_convert") },
    // pfpdf: Markdown を表紙・目次つきの PDF に組版（要 Node.js・npx で取得）。
    {
      label: "PDF組版（Markdown→PDF・pfpdf）...",
      hint: "Markdown を表紙・目次つきの PDF に組版します（日本語組版・数式・コード・Mermaid 対応）。テンプレートを選んでください。Node.js 22.12 以降が必要で、初回は pfpdf を npm から取得します。",
      onClick: () =>
        nested(
          text,
          (
            [
              ["default", "標準"],
              ["pfn", "PFN 風・青い表紙"],
              ["technical", "技術文書"],
              ["academic", "論文"],
              ["book", "書籍"],
              ["notebook", "ノート"],
              ["compact", "詰めた版面"],
            ] as const
          ).map(([t, desc]) => ({
            label: `${t}（${desc}）`,
            onClick: () => a.addFilter(`pfpdf:${t}`),
          }))
        ),
    },
  ];

  // ── 画像・3D を作る ──
  const image = (): MenuItem[] => [
    { label: "画像生成 Text-To-Image（テキスト→画像）...", onClick: () => a.addFilter("t2i") },
    // v2.0 t23d: G層2例目（Hunyuan3D-2・V2.0_t23d設計.md）。
    {
      label: "3D生成 Image-To-3D（画像→3Dモデル）...",
      hint: "接続した画像から 3D モデル（.glb）を生成します。エンジンは Hunyuan3D-2 WinPortable（初回に場所を設定）。",
      onClick: () => a.addFilter("t23d"),
    },
    DIV,
    { label: "画像のリサイズ（幅指定）...", onClick: () => a.addFilter("img_resize") },
    { label: "画像の形式変換...", onClick: () => a.addFilter("img_convert") },
  ];

  // ── 音声・動画（要 ffmpeg のものを含む）──
  const media = (): MenuItem[] => [
    // v1.4.9: マイク録音（録音→「停止」で確定。デバイスはサブメニューで選ぶ）。
    {
      label: "マイク録音（録音→停止で確定）...",
      onClick: () =>
        nested(
          media,
          ctx.audioDevices.length
            ? ctx.audioDevices.map((d) => ({
                label: d,
                onClick: () => a.addFilter(`mic_record:${d}`),
              }))
            : [
                {
                  label: "（マイクが見つかりません／ffmpeg 未検出）",
                  onClick: () => {},
                  disabled: true,
                },
              ]
        ),
    },
    { label: "Whisper用WAVに変換（16kHz mono）", onClick: () => a.addFilter("to_wav16k") },
    { label: "Whisper 文字起こし（音声→テキスト）...", onClick: () => a.addFilter("whisper") },
    {
      label: "読み上げ（テキスト→声）",
      hint: "テキストを OS の音声合成で読み上げます（Windows=SAPI / macOS=say / Linux=espeak）。読み上げるだけで完結し、出力カードは作りません。",
      onClick: () => a.addFilter("speak"),
    },
    DIV,
    { label: "音声を長さでクリップ...", onClick: () => a.addFilter("audio_clip") },
    { label: "音声のノーマライズ", onClick: () => a.addFilter("audio_norm") },
    { label: "動画を長さでクリップ...", onClick: () => a.addFilter("video_clip") },
  ];

  // ── 流れを組む（途中の制御／きっかけ）──
  const control = (): MenuItem[] => [
    {
      label: "セレクタ（最初の有データ枝を採用）",
      hint: "入力の順に見て、最初にデータを返した枝を採用します。成功枝/失敗枝の合流点（矢印の通過条件と組み合わせて使います）。",
      onClick: () => a.addFilter("select"),
    },
    {
      label: "記録（途中を残す・素通し）",
      hint:
        "矢印の途中に置きます。データはそのまま下流へ通しながら、通った中身を" +
        "ファイルに書き出してカードにします（同じ名前で毎回上書き）。\n" +
        "フローの途中の結果はふつう残らないので、1周流したあとに「何がどう変わったか」を" +
        "読み返したいところに置いてください。",
      onClick: () => a.addFilter("tap"),
    },
    {
      label: "問い合わせ（途中で人に聞く）",
      hint:
        "実行がここまで来たら、いったん人の答えを待ちます。矢印は2種類つなぎます — " +
        "ふつうの矢印で「何について聞くか（材料）」を送り、付箋を「役割＝答え」の矢印で" +
        "繋いでそこに答えを書きます（答えの付箋を用意していなければ、最初の実行で" +
        "作られます）。書いてから、もう一度 ▶ を押してください。\n" +
        "前か後ろでしか口を挟めなかったフローに、途中で判断を入れるためのカードです。",
      onClick: () => a.addFilter("ask"),
    },
    {
      label: "反復（納得するまで繰り返す）",
      hint:
        "上流のカードをもう一度たどり直します。判定 → 直して判定、のように" +
        "「練り直す」流れが描けます。\n" +
        "作り方: ①このカードの入力に、繰り返したい流れの出口をつなぐ ②このカードから" +
        "戻したい上流のカードへ矢印を引き、その矢印を「役割＝前周の結果」にする。\n" +
        "止まり方は、最大周回数（暴走止め・必須）と、出力に現れたら終わりにする語です。",
      onClick: () => a.addFilter("loop"),
    },
    DIV,
    // ── きっかけ（フローを起動するカード）──
    {
      label: "トリガ（設置型▶・一括発行）",
      hint: "▶を押すと、リクエスト矢印の先につないだフィルタを実行します。複数につなげば一括発行できます。",
      onClick: () => a.addFilter("op_trigger"),
    },
    {
      label: "タイマ（周期・時刻で発行）...",
      hint: "指定した周期（秒）または時刻（HH:MM）に、矢印の先のフィルタを自動実行します。発火間隔の下限と累計回数の上限（ヒューズ）付き。",
      onClick: () => a.addFilter("op_timer"),
    },
    {
      label: "ウォッチャ（ファイル監視で発行）...",
      hint: "ファイルやフォルダを監視し、作成・更新を検出したら矢印の先のフィルタを自動実行します。静穏時間（debounce）とヒューズ付き。",
      onClick: () => a.addFilter("op_watch"),
    },
    {
      label: "ドロップポイント（データ入口・自動実行）",
      hint: "ファイルやカードを落とすと、つないだ下流フローを自動実行するデータ投入口です。",
      onClick: () => a.addFilter("drop_point"),
    },
    {
      label: "音声（話しかけて発行・声で報告）...",
      hint: "稼働中はマイクで聞き取り、リクエスト矢印の先のカード名（言い回し）を含む発話でそのフローを実行し、完了・失敗を声で報告します。言い回しを除いた中身は書き出し先のファイル（既定 音声/発話.txt）に入ります。",
      onClick: () => a.addFilter("op_voice"),
    },
    {
      label: "会話へ送る（テキストを会話コマンドへ）",
      hint: "フローの終端に置くと、流れてきたテキストを話しかけたのと同じ扱いで稼働中の会話コマンドへ渡します。音声ファイル→文字起こし→ここ、で録音も扱えます。",
      onClick: () => a.addFilter("voice_send"),
    },
  ];

  // ── プログラムを動かす ──
  const programs = (): MenuItem[] => [
    // v1.5: フィルタ/コマンド/ジェネレータの別は設定ダイアログの Type で選ぶ
    {
      label: "外部プログラム（データを通す）...",
      hint: "手持ちのコマンドラインツールをカードにします。入力を受けて結果を返すフィルタ・単発のコマンド・ジェネレータの別は設定で選びます。",
      onClick: () => a.addFilter("external"),
    },
    // シェルカード統合（2026-07-06）: シェル種別・コマンド・ウィンドウは設定ダイアログで選ぶ。
    {
      label: "コマンドプロンプト / PowerShell ...",
      hint: "シェルでコマンドを実行するカードを追加します。ウィンドウを開いたまま対話・実行して閉じる・ウィンドウなしで結果をパネル表示、を設定で選べます。",
      onClick: () => a.addFilter("shell"),
    },
    DIV,
    { label: "アプリを起動（インストール済みから選択）...", onClick: () => a.addLauncher("installed") },
    { label: "アプリを起動（.exe を選択）...", onClick: () => a.addLauncher("program") },
    DIV,
    {
      label: "新規カードを登録（フォルダの未登録ファイル）",
      hint: "フォルダ直下の未登録ファイルをカードとして登録します。ウォッチャのリクエスト矢印の先に置くと、アプリの書き出しやドロップされたファイルが自動でキャンバスに現れます。",
      onClick: () => a.addFilter("import_new"),
    },
  ];

  // ── 自分の部品（ライブラリ・モジュールの口）──
  const hasCards = ctx.launcherLibrary.length > 0 || ctx.library.length > 0;
  const hasModules = ctx.moduleLibrary.length > 0;
  const editHint = a.manage
    ? "項目を右クリックすると名前の編集ができます（「カテゴリ/名前」でメニューを畳む・既存カテゴリへ移動）。"
    : undefined;
  const mine = (): MenuItem[] => [
    ...(hasCards
      ? [
          { label: "登録したカード", hint: editHint, onClick: () => {}, header: true },
          ...groupBySlash(
            [
              ...ctx.launcherLibrary.map((name) => ({
                name,
                pick: (n: string) => a.addLibraryLauncher(n),
                alt: a.manage ? (n: string) => a.manage!.libAlt("launcher", n) : undefined,
              })),
              ...ctx.library.map((name) => ({
                name,
                pick: (n: string) => a.addLibraryFilter(n),
                alt: a.manage ? (n: string) => a.manage!.libAlt("filter", n) : undefined,
              })),
            ],
            (items) => nested(mine, items)
          ),
        ]
      : []),
    // ── モジュール（v1.5.8 WS-M M2・§10.1）──
    ...(hasModules
      ? [
          ...(hasCards ? [DIV] : []),
          { label: "モジュール", hint: editHint, onClick: () => {}, header: true },
          ...groupBySlash(
            ctx.moduleLibrary.map((name) => ({
              name,
              hint: "モジュール（カード・矢印・データ同梱）をこの場所にロック済み図形ごと展開します。展開後のカードは普通のカードと同等です（透過＝インライン展開）。",
              pick: (n: string) => a.addLibraryModule(n),
              alt: a.manage ? (n: string) => a.manage!.libAlt("module", n) : undefined,
            })),
            (items) => nested(mine, items)
          ),
        ]
      : []),
    ...(!hasCards && !hasModules
      ? [
          {
            label: "（まだ登録がありません）",
            hint: "カードを右クリック →「ライブラリに登録」で、ここに自分の部品として並びます。",
            onClick: () => {},
            disabled: true,
          },
        ]
      : []),
    // v1.5.6 WS-M M1（§9.1 手動設置）: 先に入口・出口を置いて中を組む。
    DIV,
    { label: "モジュールの口", onClick: () => {}, header: true },
    {
      label: "IN（モジュールの入口）",
      hint: "データの入口カード。外から来るフロー矢印をここに受け、中のフィルタへ流します（素通し）。モジュールの差し替え可能な口になります。",
      onClick: () => a.addFilter("op_in"),
    },
    {
      label: "OUT（モジュールの出口・▶実行）",
      hint: "データの出口カード。▶を押すと上流をさかのぼって実行し、結果カードが横に生まれます（何度でも押せる口）。",
      onClick: () => a.addFilter("op_out"),
    },
    ...(a.manage && (hasCards || hasModules)
      ? [
          DIV,
          {
            label: "ライブラリから削除 ...",
            danger: true,
            onClick: () =>
              nested(mine, [
                ...ctx.launcherLibrary.map((name) => ({
                  label: `${name} を削除`,
                  danger: true,
                  onClick: () => a.manage!.deleteLauncher(name),
                })),
                ...ctx.library.map((name) => ({
                  label: `${name} を削除`,
                  danger: true,
                  onClick: () => a.manage!.deleteFilter(name),
                })),
                ...ctx.moduleLibrary.map((name) => ({
                  label: `${name} を削除`,
                  danger: true,
                  onClick: () => a.manage!.deleteModule(name),
                })),
              ]),
          },
        ]
      : []),
  ];

  return [
    {
      label: "AI に頼む ...",
      icon: "agent",
      hint: "エージェント・AI との対話・AI による変換・依頼からフローを組むコンストラクタ。",
      onClick: () => open(askAi()),
    },
    {
      label: "調べる・集める ...",
      icon: "search",
      hint: "Web 検索・ページやフィードの取得・手元の文書の索引と検索。",
      onClick: () => open(gather()),
    },
    {
      label: "文章を加工する ...",
      icon: "text",
      hint: "行の抽出・置換・並べ替え・連結・差分・文字コード変換・PDF 組版など。",
      onClick: () => open(text()),
    },
    {
      label: "画像・3D を作る ...",
      icon: "image",
      hint: "画像生成・3D 生成・画像のリサイズと形式変換。",
      onClick: () => open(image()),
    },
    {
      label: "音声・動画 ...",
      icon: "mic",
      hint: "録音・文字起こし・読み上げ・クリップ・ノーマライズ。",
      onClick: () => open(media()),
    },
    {
      label: "流れを組む ...",
      icon: "flow",
      hint: "途中の制御（セレクタ・記録・問い合わせ・反復）と、フローを起動するきっかけ（トリガ・タイマ・ウォッチャ・音声）。",
      onClick: () => open(control()),
    },
    {
      label: "プログラムを動かす ...",
      icon: "program",
      hint: "外部プログラム・コマンドプロンプト / PowerShell・アプリの起動・フォルダの新規ファイルの登録。",
      onClick: () => open(programs()),
    },
    {
      label: "自分の部品 ...",
      icon: "parts",
      hint: "ライブラリに登録したカードとモジュール、モジュールの入口・出口（IN / OUT）。",
      onClick: () => open(mine()),
    },
  ];
}

export function buildCanvasMenu(
  pos: { canvasX: number; canvasY: number },
  ctx: CanvasMenuCtx,
  a: MenuActions
): MenuItem[] {
  // v1.3.4: カテゴリ別に区切り線で分ける。選択系は選択があるときだけ先頭に出る。
  // v1.3.5: フォーカス・整列はカード＋コメントの合計で判定（コメントも整列対象）。
  //         一括操作（まとめて…）はカード専用なのでカード数だけで判定。
  const selTotal = ctx.selectionCount + ctx.noteCount;
  // 図形も含めた選択の数（フォーカス・囲む・図形の追加で使う。整列はカード＋コメントだけ）。
  const selAll = selTotal + ctx.shapeCount;
  // 選択があれば、選んだ形でその選択を囲む。無ければ右クリックした所に置く。
  const placeShape = (k: string) => (selAll ? a.shapeAroundSelection(k) : a.shapeAdd(k, pos.canvasX, pos.canvasY));
  // v1.5.12 メニュー再編: ライブラリ項目の右クリック＝名前の編集メニュー。
  // ①「名前を編集」（自由改名。「/」でカテゴリ分け）②「既存カテゴリへ移動」の2機能。
  const libCat = (n: string) => {
    const i = n.indexOf("/");
    return i > 0 && i < n.length - 1 ? n.slice(0, i).trim() : "";
  };
  const libAltMenu = (kind: "launcher" | "filter" | "module", name: string, allNames: string[]) => {
    const cur = libCat(name);
    const cats = [...new Set(allNames.map(libCat).filter((c) => c && c !== cur))];
    a.openSubmenu([
      { label: name, onClick: () => {}, header: true },
      {
        label: "名前を編集 ...",
        hint: "登録名を変更します。「カテゴリ/名前」の形にするとメニューがカテゴリに畳まれます（配置・展開済みのカードには影響しません）。",
        onClick: () => a.renameLibrary(kind, name),
      },
      ...cats.map((c) => ({
        label: `${c} へ移動`,
        onClick: () => a.moveLibraryCategory(kind, name, c),
      })),
      ...(cur
        ? [
            {
              label: "カテゴリから出す（平置きに戻す）",
              onClick: () => a.moveLibraryCategory(kind, name, ""),
            },
          ]
        : []),
    ]);
  };
  const userCardNames = [...ctx.launcherLibrary, ...ctx.library];
  // メニュー再編（2026-07-12）: 「自動化カードを追加」は共有ビルダー（buildAutomationAddSub）
  // で構築し、矢印引き出しメニューと名称・構造を揃える。位置はここで束縛。ライブラリ管理
  // （右クリック名前編集・削除）はキャンバスメニュー専用なので manage で渡す。
  const automationAddSub: MenuItem[] = buildAutomationAddSub(
    {
      library: ctx.library,
      launcherLibrary: ctx.launcherLibrary,
      moduleLibrary: ctx.moduleLibrary,
      audioDevices: ctx.audioDevices,
    },
    {
      openSubmenu: a.openSubmenu,
      addLauncher: (builtin) => a.addLauncher(builtin, pos.canvasX, pos.canvasY),
      addFilter: (builtin) => a.addFilter(builtin, pos.canvasX, pos.canvasY),
      addLibraryLauncher: (name) => a.addLibraryLauncher(name, pos.canvasX, pos.canvasY),
      addLibraryFilter: (name) => a.addLibraryFilter(name, pos.canvasX, pos.canvasY),
      addLibraryModule: (name) => a.addLibraryModule(name, pos.canvasX, pos.canvasY),
      manage: {
        libAlt: (kind, name) =>
          libAltMenu(kind, name, kind === "module" ? ctx.moduleLibrary : userCardNames),
        deleteLauncher: a.deleteLibraryLauncher,
        deleteFilter: a.deleteLibraryFilter,
        deleteModule: a.deleteLibraryModule,
      },
    }
  );
  // v1.4.29 ②: メニュー再整理。トップは「よく使う作成・配置＋探す・並べる」に絞り、低頻度の
  // 保守系（実身化・ゴミ箱・掃除）／プロジェクト作成／表示・設定を各1段のサブメニューへ畳む。
  // openSubmenu は「戻る」導線の無いその場差し替えなので、既に深い項目（自動化＝フィルタは
  // 2〜3段）はトップに残し、畳むのは中身が浅い（1段のリーフ）グループに限る。
  const cleanupSub: MenuItem[] = [
    {
      label: "すべて実身化（持ち出し）...",
      hint: "プロジェクト内のすべての仮身を実身化し、データをプロジェクトフォルダに書き出します。",
      onClick: () => a.commitAll(),
    },
    {
      label: "リンク切れを修復...",
      hint: "実ファイルが見つからない（薄赤の）実身を、このプロジェクトのフォルダの中から探して繋ぎ直します。プロジェクトをフォルダごと移動した後や、中でファイルを動かした後に。まず件数を確認してから実行します（候補が複数あるもの・見つからないものはそのまま残るので、右クリック「実ファイルを再リンク」か「CASから復元」で個別に対応してください）。",
      onClick: () => a.repairLinks(),
    },
    // v1.7 P2: 一括更新確認（明示操作なので pull 原則と矛盾しない・計画 §3 P2）。
    {
      label: "URLカードの更新を確認...",
      hint: "このプロジェクトの取得済みURLカードをすべて確認し、内容が変わったカードに更新マークを付けます（実身は作りません。同じサイトへは間隔を空けて順番にアクセスします）。",
      onClick: () => a.checkAllUrlUpdates(),
    },
    {
      label: "ゴミ箱を開く ...",
      hint: "削除したカード・コメント・図形を一覧して、復活または完全削除します。UNDO履歴を掃除した後でも、ここからならいつでも復活できます。",
      onClick: () => a.openTrash(),
    },
    {
      label: "履歴・キャッシュを掃除...",
      hint: "UNDO/REDO履歴と、サムネイル・一時プレビューのキャッシュを掃除します。キャッシュは必要時に自動再生成されます（ゴミ箱の中身は残り、「ゴミ箱を開く」から復活できます）。",
      onClick: () => a.cleanCaches(),
    },
    {
      label: "孤立データを削除（正規化）...",
      hint: "どのカードからも参照されなくなった実身データ（CAS）を削除して容量を回収します。まず件数・サイズを確認してから実行します（生きたカード・ゴミ箱・履歴は残ります）。先に「ゴミ箱を空にする」と回収量が増えます。",
      onClick: () => a.gcCas(),
    },
    // v1.5.8 WS-M M2（T3 決着・§10.1）: 個人ライブラリのバックアップ代用。
    // ライブラリはプロジェクトに付いていかないため、zip で持ち出すときはここで写しを置く。
    {
      label: "個人ライブラリをプロジェクトへ書き出し...",
      hint: "アプリ共通の個人ライブラリ（ユーザーのフィルタ・ランチャー・モジュール）の写しを、このプロジェクトの「ライブラリバックアップ」フォルダに書き出します（バックアップ代用。プロジェクトをzipで渡してもライブラリは自動では付いていきません）。",
      onClick: () => a.exportLibraries(),
    },
    // v1.5.9: 読み戻し（別PCへの移植・ライブラリを壊したときの復元）。
    {
      label: "ライブラリバックアップから取り込み ...",
      hint: "このプロジェクトの「ライブラリバックアップ」フォルダ（別の環境で書き出したもの）から、フィルタ・ランチャー・モジュールを選んで自分の個人ライブラリへ戻します（同名は上書き）。",
      onClick: () => a.importLibraries(),
    },
  ];
  const newProjectSub: MenuItem[] = [
    {
      label: "新規プロジェクトを内包...",
      hint: "新しいサブプロジェクトを作成し、このプロジェクトの中に実身として内包します。",
      onClick: () => a.newSubproject(false, pos.canvasX, pos.canvasY),
    },
    {
      label: "新規プロジェクトを分岐（フォーク）...",
      hint: "このプロジェクトをフォーク（複製）して、兄弟プロジェクトを新規作成します。元のプロジェクトはそのまま残ります。",
      onClick: () => a.newSubproject(true, pos.canvasX, pos.canvasY),
    },
    {
      label: "既存プロジェクトへのリンクを配置...",
      hint: "既にあるTexoSプロジェクトのフォルダを選び、そこへ移動できるリンクカードをこの場所に置きます。",
      onClick: () => a.linkProject(pos.canvasX, pos.canvasY),
    },
  ];
  const settingsSub: MenuItem[] = [
    {
      label: "UIカラー ...",
      hint: "配色テーマを選びます。選ぶたびにその場でプレビューされ、OKで確定します。",
      // v1.4.16: 連続で見比べられるよう、選んでもメニューは開いたまま（keepOpen）。
      onClick: () => a.openSubmenu(themeSubmenu(a, ctx.theme)),
    },
    {
      label: "明るさ・コントラスト ...",
      hint: "画面全体をワンタッチで明るく／暗く、コントラストを強く／弱く調整します（テーマはそのまま）。連続で操作でき、OKで閉じます。",
      onClick: () => a.openSubmenu(adjustSubmenu(a)),
    },
    {
      // v1.3.4: メニュー項目の説明ツールチップを出すか。慣れたらオフにできる。
      label: (ctx.menuHints ? "✓ " : "　") + "メニューのツールチップを表示",
      hint: "各メニュー項目にカーソルを合わせたとき、このような説明を表示します。オフにすると非表示になります。",
      onClick: () => a.toggleMenuHints(),
    },
    {
      // v1.4.29: カードのホバー説明（種別・メモ・使い方・状態）を出すか。メニューとは別系統。
      label: (ctx.cardHints ? "✓ " : "　") + "カードのツールチップを表示",
      hint: "カードにカーソルを合わせたときの説明（種別・メモ・使い方や仮身/実身の状態）を表示します。オフにすると非表示になります。",
      onClick: () => a.toggleCardHints(),
    },
    {
      // v1.5.4 WS-P2: リクエスト矢印（op カードの発行線・破線琥珀）の表示トグル。
      label: (ctx.showReqArrows ? "✓ " : "　") + "リクエスト矢印を表示",
      hint: "トリガ・タイマ・ウォッチャから引いたリクエスト矢印（破線）の表示/非表示を切り替えます。非表示でも発行は動き続けます。",
      onClick: () => a.toggleReqArrows(),
    },
    {
      // v2.1 編集権: 複数の PC で開いたままにする運用向け。
      label: "「表示のみ」になるまでの時間 ...",
      hint: "しばらく操作が無いと、この PC は「表示のみ」になり編集権を手放します（別の PC でそのまま編集を始められます）。その時間を分で指定します。既定は5分。",
      onClick: () => a.setEditIdle(),
    },
    {
      // v1.8.7 実行トレース: オンの間の実行は、各カードの入出力の中身（テキスト先頭4KB）・
      // SHA-256・外部コマンドの stderr まで .texos/logs に記録する。オフでも成否・時間・名前は残る。
      label: (ctx.debugTrace ? "✓ " : "　") + "デバッグモード（実行ログに中身を記録）",
      hint: "オンにすると、フロー実行時に各カードが受け取った入力・出した結果の中身（テキスト先頭4KB）や外部コマンドの stderr までログに残します。カード右クリック「実行ログを見る」で確認できます。オフでも成否・所要時間・データ名は記録されます。",
      onClick: () => a.toggleDebugTrace(),
    },
    {
      // v1.11 MCP 接続: 同じPCの AI エージェント（Claude Code 等）から、開いているプロジェクトの
      // カード作成・配線・実行を受け付ける。既定オフ。オフにすると口ごと閉じる。
      label: (ctx.mcpEnabled ? "✓ " : "　") + "AIエージェント接続（MCP）を受け付ける",
      hint: "オンにすると、同じPCの AI エージェント（Claude Code 等）が MCP 経由でこのプロジェクトのカードを作成・配線・実行できます。ネットワークには公開しません（名前付きパイプ＋トークン）。外部プログラムを呼ぶフローを実行されることがあるので、使うときだけオンにしてください。",
      onClick: () => a.toggleMcp(),
    },

    {
      // v2.0 メニュー再編: 設定はカードの一覧に混ぜない（旧「Web ...」から移動）。
      label: "Web検索エンジンの管理（SearXNG）...",
      hint: "キーワード検索に使う検索エンジン（SearXNG）を、この PC の中だけで動かします。未導入なら「導入する」1回で自動で組み立てます（約200MB・API キー／Docker 不要）。試験検索・停止・入れ直しもここから。",
      onClick: () => a.addFilter("searxng_manage", pos.canvasX, pos.canvasY),
    },
    {
      label: "ショートカット一覧（?）",
      hint: "キーボードショートカットの一覧を表示します（? または F1 キーでも開閉できます）。",
      onClick: () => a.showHelp(),
    },
  ];
  return compact([
    // ── 選択系（選択があるときだけ）──
    ...(selAll
      ? [{
          label: "選択範囲にフォーカス",
          shortcut: "F",
          hint: "選択したカード・コメントが画面いっぱいに収まるよう、ズームと位置を合わせます（キーボードの F でも実行できます）。",
          onClick: () => a.focusSelection(),
        }]
      : []),
    // v1.4.23 ③: 選択部を囲む図形（角丸四角）を作って選択状態で渡す。囲んでから
    // 図形ドラッグ＝分離モードで、混在する密集地から選択だけを新グループにできる。
    ...(selAll
      ? [{
          label: "選択を図形で囲む",
          hint: "選択したカード・コメント・図形を囲む角丸四角の図形を作り、選択状態のまま渡します（図形は囲んだ図形の後ろに置きます）。図形をドラッグすると中身ごと動くので、密集した場所から思考のまとまりを切り出せます。別の形で囲むには「図形を追加」から形を選びます。",
          onClick: () => a.shapeAroundSelection(),
        }]
      : []),
    ...(selTotal >= 2
      ? [{
          label: "選択を整列 ...",
          hint: "選択したカード・コメントを、横一列／縦一列／格子状／均等配置に並べ替えます。",
          onClick: () => a.openSubmenu(ctx.alignItems),
        }]
      : []),
    ...(ctx.selectionCount >= 2
      ? [{
          label: "選択カードをまとめて ...",
          hint: "選択したカードをまとめて実身化・仮身化・クリップボードにコピー・別プロジェクトへ送付・削除します。",
          onClick: () => a.openSubmenu(ctx.bulkItems),
        }]
      : []),
    DIV,
    // 2026-12 アイコン統一: トップの「エージェントを置く」は廃止（カードを置く → AI に頼む にある・
    // トップは操作の一覧なのでアイコンも付けない）。
    // ── 作成・配置系（よく使う。トップに残す）──
    {
      label: "クリップボードから貼り付け",
      hint: "OSのクリップボードの内容（画像・テキスト・URL）をカードとして取り込みます。",
      shortcut: "Ctrl+V",
      onClick: () => a.paste(pos.canvasX, pos.canvasY),
    },
    {
      label: "ファイルを配置...",
      hint: "PC上のファイルを選び、仮身（元ファイルを指す参照カード）としてこの場所に置きます。ドラッグ＆ドロップでも配置できます。",
      onClick: () => a.contextPlace(pos.canvasX, pos.canvasY),
    },
    {
      label: "コメントを追加...",
      hint: "自由に書ける付箋（コメントカード）をこの場所に作ります。色・文字サイズ・見出し行・フォント・傾きは右クリックから変えられます。",
      onClick: () => a.addNote(pos.canvasX, pos.canvasY),
    },
    {
      // メニュー再編（2026-07-12）: 型（拡張子）を選んで空の仮身カードを即作る方式へ
      //（テキストカード統合・Windows の新規作成メニュー方式）。従来のOSダイアログ方式は
      // サブメニュー末尾の「Office文書など...」に残す（空だと壊れる形式の受け皿）。
      label: "新規ファイルを作成 ...",
      hint: "ファイルの種類（拡張子）を選んで、空のカードをこの場所に作ります。表示名が実ファイル名の予約になります。",
      onClick: () =>
        a.openSubmenu(
          buildNewFileSub({
            pick: (ext) => a.createEmptyFile(ext, pos.canvasX, pos.canvasY),
            otherExt: () => a.createEmptyFileOther(pos.canvasX, pos.canvasY),
            osDialog: () => a.newFile(pos.canvasX, pos.canvasY),
          })
        ),
    },
    {
      label: "URLリンクを追加...",
      hint: "Webページなどのアドレス（URL）を開けるリンクカードをこの場所に作ります。",
      onClick: () => a.addUrl(pos.canvasX, pos.canvasY),
    },
    {
      label: "図形を追加 ...",
      hint: "基本の形やフローチャートの部品をカードの背面に置きます。思考のグループ分けや、選択範囲を囲む土台、図の部品に使います。何かを選んでいる時は、選んだ形でその選択を囲みます。",
      onClick: () =>
        a.openSubmenu([
          // 図形の表現力 段階1 §7: 基本の形／フローチャートの2分類（形は src/shapes/presets.ts）。
          {
            label: "基本の形 ...",
            hint: "角丸四角・楕円・ひし形・星・吹き出しなど。カードを乗せてまとめる土台にも、図を描く部品にも使えます。",
            onClick: () => a.openSubmenu(presetMenuItems("basic", placeShape)),
          },
          {
            label: "フローチャート ...",
            hint: "処理・判断・端子・データなどフローチャートの部品。置くとすぐ中に文字を書けます（ダブルクリックで編集）。",
            onClick: () =>
              a.openSubmenu([
                ...presetMenuItems("flow", placeShape),
                DIV,
                {
                  label: "矢印（図形をつなぐ線）",
                  shapePath: "M2 8 L17 8 M13 4.5 L19 8 L13 11.5 Z",
                  hint: "図形どうしをつなぐ線です。端を図形までドラッグするとつながります。選んだ図形の上下左右の点からドラッグしても引けます。カードの矢印とは別物で、フローの実行には使いません。",
                  onClick: () => a.shapeAdd("line", pos.canvasX, pos.canvasY),
                },
              ]),
          },
          DIV,
          // v1.4.25 ⑤: 見えない格子（カード≒横4×縦3単位の38px正方）への吸着。
          // オンの間、図形の作成・移動・リサイズの対角が格子に乗る（カードは自由なまま）。
          {
            label: (ctx.shapeSnap ? "✓ " : "　") + "グリッドにスナップ",
            hint: "オンの間、図形の作成・移動・サイズ変更が見えない格子（38px）に吸着します。カードの配置は自由なままです。",
            onClick: () => a.toggleShapeSnap(),
          },
          {
            label: "全図形を今すぐグリッドへ",
            hint: "このプロジェクトの全図形の位置とサイズを格子に揃えます（Ctrl+Z で一括で戻せます）。スナップがオフでも使えます。",
            onClick: () => a.snapAllShapes(),
          },
        ]),
    },
    // v1.4.x ③: 自動化系（ランチャー／フィルタ／ユーザーのカード）は既に2〜3段深いので
    // トップに残す（追加サブへ畳むと最悪パスが4段になり「戻る」不在では使いにくい）。
    {
      label: "カードを置く ...",
      hint: "やりたいこと（AI に頼む・調べる・文章を加工する・流れを組む など）から選んで、処理のカードを置きます。",
      onClick: () => a.openSubmenu(automationAddSub),
    },
    DIV,
    // ── 探す・並べる（よく使う）＋畳んだ低頻度グループ ──
    {
      label: "カードを検索 ...",
      shortcut: "Ctrl+F",
      hint: "ラベル・コメント本文・メモ・拡張子でカードを検索し、クリックでフォーカスします（複数一致はまとめて選択も可）。",
      onClick: () => a.openSearch(),
    },
    {
      label: "整理・書き出し ...",
      hint: "すべて実身化（持ち出し）、ゴミ箱、履歴・キャッシュの掃除、孤立データの削除などの保守操作。",
      onClick: () => a.openSubmenu(cleanupSub),
    },
    {
      label: "プロジェクトを作成 ...",
      hint: "サブプロジェクトの内包・分岐（フォーク）や、既存プロジェクトへのリンク配置。",
      onClick: () => a.openSubmenu(newProjectSub),
    },
    {
      // メニュー再編（2026-07-12）: 旧・矢印引き出しメニューの「既存プロジェクトへのリンク」。
      // 登録済み一覧から選ぶ＝切り替え・作成と同格の相互リンクの入口なので1階層目に並べる。
      label: "登録プロジェクトへのリンク ...",
      hint: "TexoSに登録済み（最近開いた）プロジェクトの一覧から選び、そこへ移動できるリンクカードをこの場所に置きます。未登録のフォルダをリンクするときは「プロジェクトを作成 ... → 既存プロジェクトへのリンクを配置...」から。",
      onClick: () => a.linkRegisteredProject(pos.canvasX, pos.canvasY),
    },
    {
      // v1.8.8: プロジェクトフォルダ直下のフォルダ（内包プロジェクト・普通のフォルダ）を
      // 一覧から選んでリンクカードを置く。フォルダ選択ダイアログを経ずに済む。
      label: "内包フォルダへのリンク ...",
      hint: "このプロジェクトのフォルダ直下にあるフォルダ（内包プロジェクトと普通のフォルダ）の一覧から選び、リンクカードをこの場所に置きます。✓ は既にリンクカードがあるもの。未配置が2件以上あれば、まとめて配置もできます。",
      onClick: () => a.linkInnerFolders(pos.canvasX, pos.canvasY),
    },
    {
      label: "プロジェクトを切り替え...",
      hint: "別のTexoSプロジェクトを開きます（現在のプロジェクトは自動で保存されます）。",
      onClick: () => a.switchProject(),
    },
    DIV,
    // ── 表示・設定（低頻度・畳む）──
    {
      label: "表示・設定 ...",
      hint: "UIカラー、明るさ・コントラスト、メニューの説明表示、ショートカット一覧。",
      onClick: () => a.openSubmenu(settingsSub),
    },
  ]);
}


// 図形どうしをつなぐ線のメニュー（カードの矢印のメニューとは別）。
export function buildLineMenu(lineId: string, line: ShapeInfo | undefined, head: "end" | "start" | "none", route: "elbow" | "straight", a: MenuActions): MenuItem[] {
  const st = parseStroke(line?.stroke);
  const setStroke = (patch: Partial<typeof st>) =>
    a.lineUpdate(lineId, { stroke: JSON.stringify({ ...st, ...patch }) });
  const mark = (on: boolean) => (on ? "✓ " : "　");
  return [
    { label: line?.label ? `線「${line.label}」` : "図形をつなぐ線", onClick: () => {}, header: true },
    {
      label: "矢尻 ...",
      hint: "矢印の向きを変えます。",
      onClick: () =>
        a.openSubmenu([
          { label: mark(head === "end") + "正向き（→）", onClick: () => a.lineUpdate(lineId, { head: "end" }) },
          { label: mark(head === "start") + "逆向き（←）", onClick: () => a.lineUpdate(lineId, { head: "start" }) },
          { label: mark(head === "none") + "なし（ただの線）", onClick: () => a.lineUpdate(lineId, { head: "none" }) },
        ]),
    },
    {
      label: "線の形 ...",
      onClick: () =>
        a.openSubmenu([
          { label: mark(route === "elbow") + "カギ線（縦と横で折れる）", onClick: () => a.lineUpdate(lineId, { route: "elbow" }) },
          { label: mark(route === "straight") + "直線", onClick: () => a.lineUpdate(lineId, { route: "straight" }) },
        ]),
    },
    {
      label: "文字を編集 ...",
      shortcut: "ダブルクリック",
      hint: "線の横に添える文字です。線と重ならない位置に出ます。",
      onClick: () => a.lineLabel(lineId),
    },
    {
      label: "線 ...",
      hint: "線の色・太さ・種類を変えます。",
      onClick: () =>
        a.openSubmenu([
          { label: "線の色", onClick: () => {}, header: true },
          { label: mark(st.color === null) + "標準", onClick: () => setStroke({ color: null }) },
          ...STROKE_COLORS.map(([name, hex]) => ({
            label: mark(st.color === hex) + name,
            swatch: hex,
            onClick: () => setStroke({ color: hex }),
          })),
          { label: "太さ", onClick: () => {}, header: true },
          ...([["細い", 1.2], ["ふつう", 2], ["太い", 3], ["とても太い", 5]] as [string, number][]).map(([name, wd]) => ({
            label: mark((st.width ?? 2) === wd) + name,
            onClick: () => setStroke({ width: wd }),
          })),
          { label: "種類", onClick: () => {}, header: true },
          ...([["実線", "solid"], ["破線", "dash"], ["点線", "dot"]] as [string, "solid" | "dash" | "dot"][]).map(([name, dash]) => ({
            label: mark((st.dash ?? "solid") === dash) + name,
            onClick: () => setStroke({ dash }),
          })),
          DIV,
          { label: "線を最初の設定に戻す", onClick: () => a.lineUpdate(lineId, { stroke: null }) },
        ]),
    },
    {
      label: "つながっているものを選択",
      shortcut: "もう一度クリック",
      onClick: () => a.selectShapeConnected(lineId),
    },
    DIV,
    { label: "線を削除", shortcut: "Delete", danger: true, onClick: () => a.shapeDelete(lineId) },
  ];
}
