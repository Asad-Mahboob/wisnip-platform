import { visualRuntimeUrl } from "./runtime-url";
export type InlineRuntime = { source: string; sha256: string };

export function createSandboxDocument(origin: string, inline?: InlineRuntime, publicInteractions = false, fitWidth = false,
  studioSelection = false, inheritTheme = false): string {
  const scriptUrl = new URL(visualRuntimeUrl, origin).href;

  return `
    <!DOCTYPE html>
    <html${inheritTheme ? ' data-wisnip-inherited-theme' : ''}>
      <head>
        <meta charset="UTF-8" />

        <meta
          http-equiv="Content-Security-Policy"
          content="
            default-src 'none';
            script-src ${inline ? "'sha256-" + inline.sha256 + "'" : scriptUrl} 'unsafe-eval';
            style-src 'unsafe-inline';
            img-src data: blob:;
            font-src blob:;
            media-src blob:;
            connect-src data: blob:;
            object-src 'none';
            base-uri 'none';
            form-action 'none';
          "
        />

        <style>
          * {
            box-sizing: border-box;
          }

          html, body, #root {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            overflow: hidden;
          }

          body {
            font-family: system-ui, sans-serif;
          }
          ${inheritTheme ? ":where(html) { background-color: var(--wisnip-runtime-surface, transparent); color: var(--wp-text); color-scheme: var(--wisnip-runtime-scheme); }" : ""}
          ${studioSelection ? "[data-wisnip-visual-selected] > :not([data-wisnip-visual-id]) { outline: 2px solid #4f9cf9 !important; outline-offset: -2px; }" : ""}
          body[data-wisnip-public-interactions] [data-library-id] {
            cursor: pointer;
            text-decoration-line: underline;
            text-decoration-style: dotted;
            text-underline-offset: 0.2em;
          }
        </style>
      </head>

      <body${publicInteractions ? ' data-wisnip-public-interactions="true"' : ""}${fitWidth ? ' data-wisnip-fit-width="true"' : ""}${studioSelection ? ' data-wisnip-studio-selection="true"' : ""}>
        <div id="root"></div>
        ${inline ? "<script>" + inline.source + "</script>" : `<script src="${scriptUrl}"></script>`}
      </body>
    </html>
  `;
}
