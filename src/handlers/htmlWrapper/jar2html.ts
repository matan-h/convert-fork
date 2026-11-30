const CHEERPJ_LOADER_URL = "https://cjrtnc.leaningtech.com/3.1/cj3loader.js";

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

function sanitizeJarFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() || "app.jar";
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, "_");
  return clean.toLowerCase().endsWith(".jar") ? clean : `${clean}.jar`;
}

function renderStyles(): string {
  return `
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: monospace; background: #111317; color: #e6edf3; }
    body { display: grid; grid-template-rows: minmax(8rem, 1fr) minmax(12rem, 1.5fr); }
    #console-pane { padding: 16px; overflow: auto; border-bottom: 1px solid #2b313c; }
    #out { white-space: pre-wrap; word-break: break-word; margin: 0; }
    #display-pane { position: relative; width: 100%; height: 100%; overflow: hidden; background: #181c24; }
  `;
}

function renderRunnerScript(jarB64: string, jarFilename: string): string {
  const rawScript = `
    const out = document.getElementById("out");
    const displayEl = document.getElementById("display-pane");
    const append = (text) => {
      out.textContent += text;
    };

    const decodeB64Bytes = (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    };

    // Mirror console.* so JVM stdout/stderr messages appear in #out even if DevTools isn't open.
    const origLog = console.log.bind(console);
    const origWarn = console.warn.bind(console);
    const origError = console.error.bind(console);
    console.log = (...args) => {
      origLog(...args);
      append(args.map(String).join(" ") + "\\n");
    };
    console.warn = (...args) => {
      origWarn(...args);
      append("[warn] " + args.map(String).join(" ") + "\\n");
    };
    console.error = (...args) => {
      origError(...args);
      append("[error] " + args.map(String).join(" ") + "\\n");
    };

    (async () => {
      try {
        append("Loading CheerpJ JVM...\\n");
        await cheerpjInit();
        if (typeof cheerpjCreateDisplay === "function" && displayEl) {
          cheerpjCreateDisplay(-1, -1, displayEl);
        }

        const jarBytes = decodeB64Bytes(${JSON.stringify(jarB64)});
        const vfsPath = "/str/" + ${JSON.stringify(jarFilename)};
        await cheerpOSAddStringFile(vfsPath, jarBytes);

        out.textContent = "";
        await cheerpjRunJar(vfsPath);
      } catch (err) {
        append("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      }
    })();
  `;

  return escapeScriptTag(rawScript);
}

export function jar2html(jarBytes: Uint8Array, title = "Java JAR Runner"): string {
  const jarB64 = bytesToBase64(jarBytes);
  const jarFilename = sanitizeJarFilename(title);
  const safeTitle = escapeHtml(title);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>${renderStyles()}
  </style>
  <script src="${CHEERPJ_LOADER_URL}"></script>
</head>
<body>
  <div id="console-pane"><pre id="out"></pre></div>
  <div id="display-pane"></div>
  <script type="module">
${renderRunnerScript(jarB64, jarFilename)}
  </script>
</body>
</html>`;
}