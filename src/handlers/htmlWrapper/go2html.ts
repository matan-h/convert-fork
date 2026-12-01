import type { FileFormat } from "../../FormatHandler.ts";
import { bytesToBase64, wrapRunnerHtml } from "./common";
import GopherJsHandler from "../gopherJs.ts";

// a custom go2html based on go2js, since we can do better then simply embedding that 

const GO_INPUT_FORMAT = { extension: "go" } as FileFormat;
const JS_OUTPUT_FORMAT = { extension: "js" } as FileFormat;

let sharedCompiler: GopherJsHandler | undefined;
let initPromise: Promise<void> | undefined;

async function getReadyCompiler(): Promise<GopherJsHandler> {
  if (!sharedCompiler) {
    sharedCompiler = new GopherJsHandler();
  }
  if (!sharedCompiler.ready) {
    initPromise ??= sharedCompiler.init();
    await initPromise;
  }
  return sharedCompiler;
}
function toArrayBufferUint8Array(bytes: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export async function go2html(
  bytes: Uint8Array<ArrayBufferLike>,
  filename = "main.go",
): Promise<string> {
  const compiler = await getReadyCompiler();
  const safeBytes = toArrayBufferUint8Array(bytes);
  const [compiled] = await compiler.doConvert(
    [{ name: filename, bytes: safeBytes }],
    GO_INPUT_FORMAT,
    JS_OUTPUT_FORMAT,
  );

  if (!compiled) {
    throw new Error(`GopherJS produced no output for ${filename}.`);
  }

  const compiledJsB64 = bytesToBase64(compiled.bytes);

  const runnerScript = `
    const out = document.getElementById("out");
    const frame = document.getElementById("go-pane");
    const compiledJsB64 = ${JSON.stringify(compiledJsB64)};
    const nl = String.fromCharCode(10);

    const appendOut = (text) => {
      if (out) out.textContent += text;
    };

    const appendErr = (text) => {
      if (out) out.textContent += nl + text + (text.endsWith(nl) ? "" : nl);
    };

    window.addEventListener("message", (event) => {
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data;
      if (!data || data.__goRunner !== true) return;
      if (data.kind === "stdout") {
        appendOut(data.text);
      } else if (data.kind === "stderr") {
        appendErr(data.text);
      }
    });

    const sandboxDoc = \`<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body>
<script>
(() => {
  const sep = String.fromCharCode(10);
  const post = (kind, text) => {
    parent.postMessage({ __goRunner: true, kind, text }, "*");
  };
  const fmtArg = (v) => {
    if (typeof v === "string") return v;
    try { return JSON.stringify(v); } catch { return String(v); }
  };

  // GopherJS playground hook: fd 1 = stdout, fd 2 = stderr
  window.gopherjsWriteSyncHook = (fd, text) => {
    post(fd === 2 ? "stderr" : "stdout", text);
  };

  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  console.log = (...args) => {
    origLog(...args);
    post("stdout", args.map(fmtArg).join(" ") + sep);
  };
  console.warn = (...args) => {
    origWarn(...args);
    post("stderr", "[warn] " + args.map(fmtArg).join(" ") + sep);
  };
  console.error = (...args) => {
    origError(...args);
    post("stderr", args.map(fmtArg).join(" ") + sep);
  };

  window.addEventListener("error", (ev) => {
    post("stderr", ev.error?.stack ?? ev.message ?? String(ev));
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason;
    post("stderr", reason?.stack ?? String(reason));
  });

  const raw = atob(\${JSON.stringify(compiledJsB64)});
  const u8 = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
  const jsCode = new TextDecoder().decode(u8);

  const scriptEl = document.createElement("script");
  scriptEl.textContent = jsCode;
  document.body.appendChild(scriptEl);
})();
<\\/script>
</body>
</html>\`;

    try {
      if (!frame) throw new Error("Missing #go-pane element.");
      frame.srcdoc = sandboxDoc;
    } catch (e) {
      appendErr(e?.stack ?? String(e));
    }
  `;

  return wrapRunnerHtml({
    title: filename,
    runnerScript,
    bodyExtra: `<iframe id="go-pane" sandbox="allow-scripts" style="width:100%;height:70vh;border:0;background:#111317;display:none;"></iframe>`,
  });
}