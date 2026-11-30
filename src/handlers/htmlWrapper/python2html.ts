const PYODIDE_CDN_BASE = "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/";
const PYODIDE_SCRIPT_URL = `${PYODIDE_CDN_BASE}pyodide.js`;
// I couldnt get this offline, since pyodide is huge it tend to simply hang the browser if I embed it inside an HTML file.
const TURTLE_IMPORT_RE =
  /(?:^|\n)[ \t]*(?:import\s+(?:[\w.]+,\s*)*turtle(?:\s+as\s+\w+|\s*(?:#|$|\n|,)|from\s+turtle(?:\.[\w.]+)?\s+import\s+))/m;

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

function detectsTurtle(source: string): boolean {
  const codeWithoutComments = source.replace(/#.*$/gm, "");
  return (
    /(?:^|\n)[ \t]*import\s+(?:[\w.]+,\s*)*turtle(?:\s+as\s+\w+|\s*(?:#|$|\n|,))/m.test(
      codeWithoutComments,
    ) ||
    /(?:^|\n)[ \t]*from\s+turtle(?:\.[\w.]+)?\s+import\s+/m.test(codeWithoutComments)
  );
}

function renderStyles(withTurtle: boolean): string {
  const base = `
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; background: #111317; color: #e6edf3; font-family: monospace; }
    pre { white-space: pre-wrap; word-break: break-word; margin: 0; }
  `;

  if (!withTurtle) {
    return `${base}
    body { padding: 16px; }
    `;
  }

  return `${base}
    body { display: grid; grid-template-columns: minmax(18rem, 32rem) 1fr; }
    .pane { padding: 16px; overflow: auto; }
    iframe { width: 100%; height: 100%; border: 0; border-left: 1px solid #2b313c; background: #ffffff; }
    @media (max-width: 48rem) {
      body { grid-template-columns: 1fr; grid-template-rows: minmax(12rem, 40vh) 1fr; }
      iframe { border: 0; border-top: 1px solid #2b313c; }
    }
  `;
}

function renderBody(withTurtle: boolean): string {
  if (!withTurtle) {
    return `  <pre id="out"></pre>`;
  }
  return [
    `  <div class="pane"><pre id="out"></pre></div>`,
    `  <iframe id="turtle-canvas" title="Python turtle graphics"></iframe>`,
  ].join("\n");
}

function renderTurtleInitSnippet(): string {
  return `
        const canvas = document.getElementById("turtle-canvas");
        pyodide.registerJsModule("basthon_turtle_transport", {
          emit(payload) {
            canvas?.contentWindow?.postMessage(
              { source: "basthon-turtle", type: "command", command: JSON.parse(payload) },
              "*"
            );
          },
          set_event_handler() {}
        });

        append("Installing basthon-turtle...\\n");
        await pyodide.loadPackage("micropip");
        await pyodide.runPythonAsync(\`
import micropip
await micropip.install("basthon-turtle")
\`);

        const turtleHtml = pyodide.runPython(\`
import importlib.resources as resources
resources.files("basthon.turtle").joinpath("standalone.html").read_text(encoding="utf-8")
\`);

        const ready = new Promise((resolve) => {
          window.addEventListener("message", function onReady(e) {
            if (canvas && e.source === canvas.contentWindow && e.data?.type === "ready") {
              window.removeEventListener("message", onReady);
              resolve();
            }
          });
        });

        if (canvas) {
          canvas.srcdoc = turtleHtml.replace(/\\b(window\\.)?location\\.search\\b/g, '"?transport=parent"');
        }
        await ready;

        pyodide.runPython(\`
from basthon.turtle._startup import install
install()
\`);
  `;
}

function renderRunnerScript(codeB64: string, withTurtle: boolean): string {
  const turtleInit = withTurtle ? renderTurtleInitSnippet() : "";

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
        append("Loading Pyodide...\\n");
        const pyodide = await loadPyodide({ indexURL: ${JSON.stringify(PYODIDE_CDN_BASE)} });
        pyodide.setStdout({ batched: (msg) => append(msg + "\\n") });
        pyodide.setStderr({ batched: (msg) => append("[stderr] " + msg + "\\n") });
        ${turtleInit}
        out.textContent = "";
        await pyodide.runPythonAsync(decodeB64Utf8(${JSON.stringify(codeB64)}));
      } catch (err) {
        append("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      }
    })();
  `;

  return escapeScriptTag(rawScript);
}

export function python2html(sourceBytes: Uint8Array, title = "Python Runner"): string {
  const sourceText = new TextDecoder().decode(sourceBytes);
  const withTurtle = detectsTurtle(sourceText);
  const codeB64 = bytesToBase64(sourceBytes);
  const safeTitle = escapeHtml(title);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>${renderStyles(withTurtle)}
  </style>
  <script src="${PYODIDE_SCRIPT_URL}"></script>
</head>
<body>
${renderBody(withTurtle)}
  <script type="module">
${renderRunnerScript(codeB64, withTurtle)}
  </script>
</body>
</html>`;
}