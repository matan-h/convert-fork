export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function escapeScriptTag(text: string): string {
  return text.replace(/<\/(script)/gi, "<\\/$1");
}

export function renderStyles(): string {
  return `
    *, *::before, *::after { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: monospace; background: #111317; color: #e6edf3; }
    body { display: grid; grid-template-rows: 1fr; }
    #console-pane { padding: 16px; overflow: auto; }
    #out { white-space: pre-wrap; word-break: break-word; margin: 0; }
  `;
}

export interface RunnerHtmlOptions {
  title: string;
  runnerScript: string;
  headExtra?: string;
  bodyExtra?: string;
}

export function wrapRunnerHtml({
  title,
  runnerScript,
  headExtra = "",
  bodyExtra = "",
}: RunnerHtmlOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>${renderStyles()}
  </style>
  ${headExtra}
</head>
<body>
  <div id="console-pane"><pre id="out"></pre></div>
  ${bodyExtra}
  <script type="module">
${escapeScriptTag(runnerScript)}
  </script>
</body>
</html>`;
}
