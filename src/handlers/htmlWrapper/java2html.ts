const JAVA_WASM_SCRIPT_URL =
  "https://cdn.jsdelivr.net/npm/@live-codes/java-wasm/dist/java-wasm.iife.js";
const JAVA_WASM_DIST_BASE =
  "https://cdn.jsdelivr.net/npm/@live-codes/java-wasm/dist";

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeScriptTag(text: string): string {
  return text.replace(/<\/(script)/gi, "<\\/$1");
}

function inferMainClass(filename: string): string {
  const base = filename.split(/[/\\]/).pop() || "Main.java";
  const stem = base.replace(/\.[^.]+$/, "");
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(stem) ? stem : "Main";
}

function renderStyles(): string {
  return `
    *, *::before, *::after { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: monospace; background: #111317; color: #e6edf3; }
    body { display: grid; grid-template-rows: 1fr; }
    #console-pane { padding: 16px; overflow: auto; }
    #out { white-space: pre-wrap; word-break: break-word; margin: 0; }
  `;
}

function renderRunnerScript(sourceB64: string, mainClass: string): string {
  const rawScript = `
    const out = document.getElementById("out");
    const append = (text) => {
      out.textContent += text;
    };

    const decodeUtf8FromB64 = (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    };

    (async () => {
      let runtime;
      try {
        append("Initializing TeaVM / javac runtime...\\n");
        runtime = await window.JavaWasm.createRuntime({
          baseUrl: ${JSON.stringify(`${JAVA_WASM_DIST_BASE}/`)},
          teavmBaseUrl: ${JSON.stringify(`${JAVA_WASM_DIST_BASE}/teavm/`)},
          onProgress: ({ stage, detail }) => {
            append(\`[\${stage}]\${detail ? " " + detail : ""}\\n\`);
          },
        });

        const javaSource = decodeUtf8FromB64(${JSON.stringify(sourceB64)});
        out.textContent = "";
        const result = await runtime.run(javaSource, {
          mainClass: ${JSON.stringify(mainClass)},
        });

        if (result?.stdout) append(result.stdout);
        if (result?.stderr) append("\\n[stderr]\\n" + result.stderr);
      } catch (err) {
        append("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      } finally {
        runtime?.destroy?.();
      }
    })();
  `;

  return escapeScriptTag(rawScript);
}

export function java2html(bytes: Uint8Array, filename = "Main.java"): string {
  const sourceB64 = bytesToBase64(bytes);
  const mainClass = inferMainClass(filename);
  const safeTitle = escapeHtml(filename);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>${renderStyles()}
  </style>
  <script src="${JAVA_WASM_SCRIPT_URL}"></script>
</head>
<body>
  <div id="console-pane"><pre id="out"></pre></div>
  <script type="module">
${renderRunnerScript(sourceB64, mainClass)}
  </script>
</body>
</html>`;
}