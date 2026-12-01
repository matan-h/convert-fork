const HOLYC_GH_BASE = "https://cdn.jsdelivr.net/gh/ParkerrDev/HolyC-wasm@main";
const COMPILER_MODULE_URL = `${HOLYC_GH_BASE}/src/compiler.js`;
const TASKS_MODULE_URL = `${HOLYC_GH_BASE}/src/runtime/tasks.js`;
const KEYBOARD_MODULE_URL = `${HOLYC_GH_BASE}/src/runtime/keyboard.js`;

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

function renderRunnerScript(sourceB64: string): string {
  const rawScript = `
    const out = document.getElementById("out");
    const append = (text) => {
      out.textContent += text;
    };

    const decodeB64Utf8 = (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    };

    (async () => {
      try {
        append("Loading HolyC-wasm task runtime...\\n");
        const [{ compileHolyC }, { createTaskHost }, { KEY, KeyBytes }] = await Promise.all([
          import(${JSON.stringify(COMPILER_MODULE_URL)}),
          import(${JSON.stringify(TASKS_MODULE_URL)}),
          import(${JSON.stringify(KEYBOARD_MODULE_URL)}),
        ]);

        const holyCSource = decodeB64Utf8(${JSON.stringify(sourceB64)});
        const result = compileHolyC(holyCSource, { lenient: false });

        const host = createTaskHost({
          ansi: false,
          onText: (text) => append(text),
          jit: result.jit // required for runtime keyboard 
        });

        out.textContent = "";
        const { instance } = await WebAssembly.instantiate(result.bytes, { env: host.env });
        host.attach(instance);

        const forwardKey = (event) => {
          const key = KEY[event.code];
          if (key === undefined) return;

          event.preventDefault();
          const bytes = KeyBytes(key, event.type === "keydown");
          if (bytes.length) host.keyBytes(bytes);
        };

        window.addEventListener("keydown", forwardKey);
        window.addEventListener("keyup", forwardKey);

        try {
          await host.run();
        } finally {
          window.removeEventListener("keydown", forwardKey);
          window.removeEventListener("keyup", forwardKey);
          await host.dispose();
        }
      } catch (err) {
        append("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      }
    })();
  `;

  return escapeScriptTag(rawScript);
}

export function holyc2html(sourceBytes: Uint8Array, title = "HolyC Runner"): string {
  const sourceB64 = bytesToBase64(sourceBytes);
  const safeTitle = escapeHtml(title);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    body { margin: 0; padding: 16px; background: #111317; color: #e6edf3; font-family: monospace; }
    pre { white-space: pre-wrap; word-break: break-word; margin: 0; }
  </style>
</head>
<body>
  <pre id="out"></pre>
  <script type="module">
${renderRunnerScript(sourceB64)}
  </script>
</body>
</html>`;
}
