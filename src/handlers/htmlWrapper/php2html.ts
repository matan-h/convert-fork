import { bytesToBase64, wrapRunnerHtml } from "./common";

const PHP_WEB_MODULE_URL = "https://cdn.jsdelivr.net/npm/php-wasm/PhpWeb.mjs";

export function php2html(bytes: Uint8Array, filename = "index.php"): string {
  const sourceB64 = bytesToBase64(bytes);

  const runnerScript = `
    import { PhpWeb } from ${JSON.stringify(PHP_WEB_MODULE_URL)};

    const out = document.getElementById("out");
    const frame = document.getElementById("html-pane");
    const appendLog = (text) => {
      out.textContent += text;
    };

    const decodeUtf8FromB64 = (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    };

    const buildPhpWithGet = (rawCode, params) => {
      const entries = Array.from(params.entries())
        .map(([k, v]) => \`\${JSON.stringify(k)} => \${JSON.stringify(v)}\`)
        .join(", ");
      const preamble = \`<?php $_GET = [\${entries}]; $_REQUEST = array_merge($_GET, $_POST ?? []); ?>\\n\`;
      return preamble + rawCode;
    };

    const wireFormInterception = (rawCode, runWithParams) => {
      if (!frame) return;
      const onLoad = () => {
        const doc = frame.contentDocument;
        if (!doc) return;
        doc.addEventListener("submit", (event) => {
          const form = event.target;
          if (!(form instanceof HTMLFormElement)) return;
          event.preventDefault();
          const formData = new FormData(form);
          const nextParams = new URLSearchParams();
          for (const [key, val] of formData.entries()) {
            nextParams.append(key, typeof val === "string" ? val : "");
          }
          runWithParams(nextParams);
        });
      };
      frame.removeEventListener("load", frame._phpLoadHandler);
      frame._phpLoadHandler = onLoad;
      frame.addEventListener("load", onLoad);
    };

    (async () => {
      try {
        appendLog("Loading PHP Wasm runtime...\\n");
        const php = new PhpWeb();
        const rawCode = decodeUtf8FromB64(${JSON.stringify(sourceB64)});

        let htmlBuffer = "";
        let activeError = "";

        php.addEventListener("output", (event) => {
          const chunk = Array.isArray(event.detail)
            ? event.detail.join("")
            : String(event.detail ?? "");
          htmlBuffer += chunk;
        });

        php.addEventListener("error", (event) => {
          const chunk = Array.isArray(event.detail)
            ? event.detail.join("")
            : String(event.detail ?? "");
          activeError += chunk;
        });

        const executeWithParams = async (params) => {
          htmlBuffer = "";
          activeError = "";
          out.textContent = "";

          await php.run(buildPhpWithGet(rawCode, params));

          if (frame) {
            wireFormInterception(rawCode, executeWithParams);
            frame.srcdoc = htmlBuffer;
          }
          if (activeError) {
            appendLog(activeError);
          }
        };

        const initialParams = new URLSearchParams(window.location.search);
        await executeWithParams(initialParams);
      } catch (err) {
        appendLog("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      }
    })();
  `;

  return wrapRunnerHtml({
    title: filename,
    runnerScript,
    bodyExtra: `<iframe id="html-pane" sandbox="allow-scripts allow-same-origin allow-forms" style="width:100%;height:70vh;border:0;background:#ffffff;"></iframe>`,
  });
}
