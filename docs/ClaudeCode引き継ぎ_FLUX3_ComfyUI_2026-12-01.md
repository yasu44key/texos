# Claude Code引き継ぎ: FLUX 3 / ComfyUI プリセット（v2.1.3）

2026-12-01。利用者の依頼は「既存の画像生成カードからComfyUIへ接続し、FLUX 3を選びたい」。
既存のComfyUIハーネスを使い、専用パネルや新しい生成サーバーは追加していない。

## 利用者の操作

1. 別途ComfyUIを起動する（TexoSから自動起動・自動終了はしない）。
2. 画像生成カードの設定で「生成エンジン → ComfyUI（外部サーバ）」を選ぶ。
3. 「モデル → FLUX 3 Klein（高速・INT8）」を選択する。
4. 接続先は空欄なら http://127.0.0.1:8188。接続テストとモデル・ノードの検証結果を確認して保存。
5. 詳細な情景を書いたテキストカード、またはプロンプトを生成する既存AIカードをつなぎ、画像生成カードを実行。

プロンプト作成と画像生成は順番に行う想定。会話用LLMと画像用テキストエンコーダーは別の役割。
このプリセットはテキストから画像を生成する。参照画像編集のプリセットではない。
ローカルAIのモデル常駐・解放方針は既存AI実行基盤の責務。この変更ではOllama等のアンロード処理を追加していない。

## 変更箇所と契約

- `src/presets/comfy/flux3-klein-int8.json`: 同梱するAPI形式ワークフロー。9ノード。TSから直接importし、Rustのテストも同じJSONをinclude_str!で読む。
- `src/ui/comfyPresets.ts`: 選択肢、説明、出力ノード、6個の差し込み口、推奨値。
- `src/ui/ComfyT2iForm.tsx`: モデル選択、プリセット適用、既存comfy_analyzeでの検証、詳細欄の折り畳み、保存中状態。
- `src/ui/T2iSettingsDialog.tsx`: ComfyUIから内蔵エンジンへ戻す際、プリセットIDを内蔵モデル名として持ち込まない。
- `src-tauri/src/comfy.rs`: 既存実行処理は変更せず、プリセットの回帰テストと実機テストを追加。

カードのJSONは従来どおり `builtin:"t2i"`, `backend:"comfyui"`, `comfy_workflow`, `comfy_bindings`, `comfy_output` を使う。
既存の `model` フィールドに `flux3-klein-int8` を保存し、設定を開き直した際のプリセット選択を復元する。
ComfyUIバックエンドでは、このmodel文字列から直接重みをロードしない。実行内容の正本はcomfy_workflow。
JSONを手で編集するとカスタム選択になり、保存時のmodelマーカーを外す。DBスキーマ変更・マイグレーションはない。

差し込み先: prompt=4.text、seed=7.seed、steps=7.steps、guidance=7.cfg、width=6.width、height=6.height。
出力は9（SaveImage）。負プロンプトはConditioningZeroOutを通すため、このプリセットには負プロンプト口を作らない。
denoiseはワークフローで1。参照画像なしのプリセットなので変化度の口も作らない。
推奨値は16ステップ、CFG 1、1216×832、euler/simple。シード欄は空なら既存run側が毎回生成する。
プリセットの静的バインディングとcomfy.rsの自動検出が同じ6口になることをテストで確認した。
初期の接続確認とワークフロー検証は順番に実行する。共通busy状態が途中で解除され、旧検証が新しいモデル選択を上書きする競合を避ける。
カスタムワークフロー取り込み、接続先変更、従来のdiffusers経路は保持する。

## ComfyUI側に必要なモデル

配布元: https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy

```text
models/diffusion_models/flux3-image-klein-int8-convrot.safetensors
models/text_encoders/qwen3vl_4b_int8_convrot.safetensors
models/vae/flux2-vae.safetensors
```

重みのみ約11GB。モデルの取得・アクセス承認・利用条件は配布元の手続きに従う。
重みやPython/CUDA環境はTexoSのGit・インストーラーに同梱しない。モデル欠落は既存のobject_info検証で表示する。
FLUX 3対応ComfyUIが必要。このPCではv0.46.0、RTX 3090、PyTorch 2.11.0+cu130で検証。
このPCの実体は `E:\ComfyUI_windows_portable_nvidia\ComfyUI_windows_portable_New`。
FLUX 1用の内蔵diffusers FluxPipelineへ、このFLUX 3重みを直接渡す対応ではない。
専用のプロンプト拡張モデルも呼ばない。接続したAIカードで詳細な情景文を作るか、利用者がそのまま入力する。

## 検証

- TypeScript型チェック成功。
- `cargo test --lib`: 254 passed / 0 failed / 28 ignored（外部サービス等の既存実機テストは既定どおり除外）。
- `cargo test --lib comfy_live_flux3_preset -- --ignored --nocapture`: 実機成功。TexoSのparse_spec → run → POST /prompt → GET /history → GET /viewを通し、768×512のPNGを取得して寸法を検証。確認時は約3.38秒。
- 設定コンポーネントのブラウザプレビューで、モデル選択、1216×832/16/1の自動入力、サイズとシードの変更、保存、開き直した際の復元を確認。プレビューのinvokeはモックで、Rust経路は上の実機テストで別途検証した。
- 既存のQwenワークフロー検出・差し込み・検証の回帰テストを含めて成功。
- リリース用Windows NSISインストーラーは隔離したチェックアウトからビルドする。

再検証コマンド（リポジトリルートから）:

```powershell
npx tsc --noEmit
cargo test --manifest-path src-tauri/Cargo.toml --lib
# ComfyUI起動・上記3点の重みが必要
cargo test --manifest-path src-tauri/Cargo.toml --lib comfy_live_flux3_preset -- --ignored --nocapture
# 接続先を変える場合
$env:TEXOS_COMFY_ENDPOINT = 'http://127.0.0.1:8188'
npm run tauri build -- --bundles nsis
```

## 既存作業との分離・リリース

開始時点でmainのHEADはf271a21。以下に既存の未コミット変更があったため、内容を変更・コミット・リリースへ取り込まない方針で作業した。
`src/App.tsx`, `src/canvas/LinkLayer.tsx`, `src/hooks/useEditLock.tsx`, `src/objects/NoteCard.tsx`, `src/objects/ObjectCard.tsx`, `src/objects/ShapeCard.tsx`。
未追跡の.task-brainやHermes関連ノート等も今回の対象外。これらの作業をreset/cleanしないこと。

v2.1.3のバージョンはpackage.json、package-lock.json、src-tauri/Cargo.toml、Cargo.lock、tauri.conf.jsonで揃える。
公開先: https://github.com/yasu44key/texos/releases/tag/v2.1.3
配布物: texos_2.1.3_x64-setup.exe。モデルは含まない。
利用者からGitHubリリースの公開まで明示的に依頼されている。
検証用のflux3-preview.html/tsxはリポジトリやリリースソースには含めない。
