const WASMOON_ESM_URL =
  "https://cdn.jsdelivr.net/npm/wasmoon@1.16.0/+esm";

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

function renderStyles(): string {
  return `
    *, *::before, *::after { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: monospace; background: #111317; color: #e6edf3; }
    body { display: grid; grid-template-rows: 1fr; }
    #console-pane { padding: 16px; overflow: auto; }
    #out { white-space: pre-wrap; word-break: break-word; margin: 0; }
  `;
}

function renderRunnerScript(sourceB64: string): string {
  const rawScript = `
    import { LuaFactory } from ${JSON.stringify(WASMOON_ESM_URL)};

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
      let lua;
      try {
        append("Loading Lua Wasm VM...\\n");
        const factory = new LuaFactory();
        lua = await factory.createEngine();

        lua.global.set("print", (...args) => {
          const line = args.map((v) => String(v)).join("\\t") + "\\n";
          console.log(...args);
          append(line);
        });

        const luaSource = decodeUtf8FromB64(${JSON.stringify(sourceB64)});
        out.textContent = "";
        await lua.doString(luaSource);
      } catch (err) {
        append("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      } finally {
        lua?.global?.close?.();
      }
    })();
  `;

  return escapeScriptTag(rawScript);
}

export function lua2html(bytes: Uint8Array, filename = "main.lua"): string {
  const sourceB64 = bytesToBase64(bytes);
  const safeTitle = escapeHtml(filename);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>${renderStyles()}
  </style>
</head>
<body>
  <div id="console-pane"><pre id="out"></pre></div>
  <script type="module">
${renderRunnerScript(sourceB64)}
  </script>
</body>
</html>`;
}