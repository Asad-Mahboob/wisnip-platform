declare const __WISNIP_VISUAL_RUNTIME_URL__: string;

export const visualRuntimeUrl = typeof __WISNIP_VISUAL_RUNTIME_URL__ === "string"
  ? __WISNIP_VISUAL_RUNTIME_URL__
  : "/runtime/visual-runtime.js";
