import flux3Workflow from "../presets/comfy/flux3-klein-int8.json";
import type { ComfyBinding } from "./ComfyT2iForm";

export const COMFY_PRESETS = [{
  id: "flux3-klein-int8",
  label: "FLUX 3 Klein（高速・INT8）",
  description: "テキストから画像を生成します。推奨は16ステップ・ガイダンス1。接続したAIカードで詳しい情景を文章にすると効果的です。",
  workflow: flux3Workflow,
  output: "9",
  bindings: [
    { slot: "prompt", node: "4", input: "text" },
    { slot: "seed", node: "7", input: "seed" },
    { slot: "steps", node: "7", input: "steps" },
    { slot: "guidance", node: "7", input: "cfg" },
    { slot: "width", node: "6", input: "width" },
    { slot: "height", node: "6", input: "height" },
  ] satisfies ComfyBinding[],
  defaults: { steps: 16, guidance: 1, width: 1216, height: 832 },
}];
