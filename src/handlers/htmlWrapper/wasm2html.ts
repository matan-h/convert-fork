function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function escapeScriptTag(text: string): string {
  return text.replace(/<\/(script)/gi, "<\\/$1");
}

export function wasm2html(wasmBytes: Uint8Array, title = "WASM Runner"): string {
  const wasmB64 = bytesToBase64(wasmBytes);
  const safeTitle = escapeScriptTag(title);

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
    const out = document.getElementById("out");
    const append = (text) => {
      out.textContent += text;
    };

    const EBADF = 8;
    const ESUCCESS = 0;

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    let stdinQueue = new Uint8Array(0);
    let stdinEof = false;

    function promptStdin() {
      if (stdinEof) return new Uint8Array(0);

      void out.offsetHeight;

      const raw = window.prompt("Program input (stdin) — Cancel for EOF:");
      if (raw === null) {
        stdinEof = true;
        return new Uint8Array(0);
      }

      append(raw + "\\n");
      return encoder.encode(raw + "\\n");
    }

    class WasiExit extends Error {
      constructor(code) {
        super("WASI exit " + code);
        this.code = code;
      }
    }

    const decodeB64Bytes = (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    };

    try {
      const bytes = decodeB64Bytes(${JSON.stringify(wasmB64)});
      let memory = null;

      const wasi_snapshot_preview1 = {
        fd_prestat_get(_fd, _prestatPtr) {
          return EBADF;
        },
        fd_prestat_dir_name(_fd, _pathPtr, _pathLen) {
          return EBADF;
        },
        fd_read(fd, iovsPtr, iovsLen, nreadPtr) {
          if (!memory) return EBADF;
          const view = new DataView(memory.buffer);
          const memBytes = new Uint8Array(memory.buffer);

          if (fd !== 0) {
            view.setUint32(nreadPtr, 0, true);
            return ESUCCESS;
          }

          if (stdinQueue.length === 0 && !stdinEof) {
            stdinQueue = promptStdin();
          }

          let totalRead = 0;
          for (let i = 0; i < iovsLen; i++) {
            if (stdinQueue.length === 0) break;

            const ptr = view.getUint32(iovsPtr + i * 8, true);
            const len = view.getUint32(iovsPtr + i * 8 + 4, true);
            if (len === 0) continue;

            const n = Math.min(len, stdinQueue.length);
            memBytes.set(stdinQueue.subarray(0, n), ptr);
            stdinQueue = stdinQueue.subarray(n);
            totalRead += n;
          }

          view.setUint32(nreadPtr, totalRead, true);
          return ESUCCESS;
        },
        fd_write(fd, iovsPtr, iovsLen, nwrittenPtr) {
          if (!memory) return EBADF;
          const view = new DataView(memory.buffer);
          let written = 0;
          for (let i = 0; i < iovsLen; i++) {
            const ptr = view.getUint32(iovsPtr + i * 8, true);
            const len = view.getUint32(iovsPtr + i * 8 + 4, true);
            const text = decoder.decode(new Uint8Array(memory.buffer, ptr, len));
            if (fd === 1 || fd === 2) append(text);
            written += len;
          }
          view.setUint32(nwrittenPtr, written, true);
          return ESUCCESS;
        },
        fd_seek() { return ESUCCESS; },
        fd_close() { return ESUCCESS; },
        fd_fdstat_get(_fd, statPtr) {
          if (!memory) return EBADF;
          const view = new DataView(memory.buffer);
          view.setUint8(statPtr, 2);
          view.setUint16(statPtr + 2, 0, true);
          view.setBigUint64(statPtr + 8, 0n, true);
          view.setBigUint64(statPtr + 16, 0n, true);
          return ESUCCESS;
        },
        environ_sizes_get(countPtr, bufSizePtr) {
          if (!memory) return EBADF;
          const view = new DataView(memory.buffer);
          view.setUint32(countPtr, 0, true);
          view.setUint32(bufSizePtr, 0, true);
          return ESUCCESS;
        },
        environ_get() { return ESUCCESS; },
        args_sizes_get(argcPtr, argvBufSizePtr) {
          if (!memory) return EBADF;
          const view = new DataView(memory.buffer);
          view.setUint32(argcPtr, 0, true);
          view.setUint32(argvBufSizePtr, 0, true);
          return ESUCCESS;
        },
        args_get() { return ESUCCESS; },
        proc_exit(code) {
          throw new WasiExit(code);
        },
      };

      const { instance } = await WebAssembly.instantiate(bytes, { wasi_snapshot_preview1 });
      memory = instance.exports.memory;
      if (typeof instance.exports._start === "function") {
        instance.exports._start();
      }
    } catch (err) {
      if (!(err instanceof WasiExit) || err.code !== 0) {
        append("\\n[error] " + (err?.stack ?? String(err)) + "\\n");
      }
    }
  </script>
</body>
</html>`;
}
