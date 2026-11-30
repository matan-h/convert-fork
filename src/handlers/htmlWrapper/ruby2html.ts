const RUBY_WASM_ESM_URL =
  "https://cdn.jsdelivr.net/npm/@ruby/wasm-wasi@2.8.1/dist/browser/+esm";
const RUBY_WASM_BINARY_URL =
  "https://cdn.jsdelivr.net/npm/@ruby/3.4-wasm-wasi@2.8.1/dist/ruby.wasm";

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
    import { DefaultRubyVM } from ${JSON.stringify(RUBY_WASM_ESM_URL)};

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
      try {
        append("Loading Ruby Wasm interpreter...\\n");
        const response = await fetch(${JSON.stringify(RUBY_WASM_BINARY_URL)});
        if (!response.ok) {
          throw new Error(\`Failed to fetch wasm binary: \${response.status} \${response.statusText}\`);
        }

        const module = await WebAssembly.compileStreaming(response);
        const { vm } = await DefaultRubyVM(module);

        let consoleLineBuffer = "";
        globalThis.__rubyWriteOut = (str, isErr = false) => {
          const text = String(str ?? "");
          append(text);

          consoleLineBuffer += text;
          const lines = consoleLineBuffer.split("\\n");
          consoleLineBuffer = lines.pop() ?? "";
          for (const line of lines) {
            if (isErr) console.error(line);
            else console.log(line);
          }
        };

        out.textContent = "";

        vm.eval(\`
          class HtmlStreamIO
            def initialize(is_err = false)
              @is_err = is_err
            end

            def write(*args)
              total = 0
              args.each do |arg|
                s = arg.to_s
                JS.global.call(:__rubyWriteOut, s, @is_err)
                total += s.bytesize
              end
              total
            end

            def flush
              self
            end
          end

          begin
            require "js"
            $stdout = HtmlStreamIO.new(false)
            $stderr = HtmlStreamIO.new(true)
          rescue LoadError
            # Fallback if "js" extension is not bundled in this wasm binary
          end
        \`);

        const rubySource = decodeUtf8FromB64(${JSON.stringify(sourceB64)});
        vm.eval(rubySource);

        if (consoleLineBuffer.length > 0) {
          console.log(consoleLineBuffer);
          consoleLineBuffer = "";
        }
      } catch (err) {
        append("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      }
    })();
  `;

  return escapeScriptTag(rawScript);
}

export function ruby2html(bytes: Uint8Array, filename = "main.rb"): string {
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