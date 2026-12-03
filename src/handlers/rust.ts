
import Formats from "src/Formats.ts";
import type {
  FileData,
  FileFormat,
  FormatDefinition,
  FormatHandler,
} from "../FormatHandler.ts";

import { changeExt, ownedBytes } from "src/common/index.ts";
import type { ConvertContext } from "src/ui/ProgressStore.ts";

import {
  File,
  Directory,
  OpenFile,
  ConsoleStdout,
  PreopenDirectory,
} from "@bjorn3/browser_wasi_shim";

import {
  WASIFarm,
} from "@oligami/browser_wasi_shim-threads";

import rustcWasmGzUrl from "built/rust-wasm/rustc_opt.wasm.gz?url";

import rustWorkerUrl from "./rust/rustc-runner.worker.ts?worker&url";

import { parseTar } from "nanotar";
import { fetchGzip } from "src/common/gzip.ts";

type TargetKey = "wasm32-wasip1" | "x86_64-unknown-linux-musl";

type TargetSpec = {
  triple: TargetKey;
  format: FormatDefinition;
};

const TARGETS: Record<string, TargetSpec> = {
  wasm: {
    triple: "wasm32-wasip1",
    format: Formats.WASM,
  },
  "x86-64-linux": {
    triple: "x86_64-unknown-linux-musl",
    format: Formats.ELF,
  },
};

const SYSROOT_TAR_URLS = import.meta.glob<string>(
  "/built/rust-wasm/sysroots/*.tar.gz",
  {
    eager: true,
    query: "?url",
    import: "default",
  },
);

// The memory minimum is based on the existing rustc memory
// configuration. Keep this consistent with the compiler module.
const MEMORY_CONFIG = {
  initial: 399,
  maximum: 16384,
} as const;

type FsTree = Map<string, File | FsTree>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function createSharedMemory(ctx?: ConvertContext): WebAssembly.Memory {
  ctx?.log("Checking cross-origin isolation and SharedArrayBuffer...");

  if (
    typeof SharedArrayBuffer === "undefined" ||
    !globalThis.crossOriginIsolated
  ) {
    ctx?.log("Missing cross-origin isolation or SharedArrayBuffer", "error");
    throw new Error(
      "Rust compilation requires cross-origin isolation. " +
      "Configure COOP and COEP headers to enable SharedArrayBuffer.",
    );
  }

  ctx?.log(
    `Allocating shared WebAssembly.Memory (initial: ${MEMORY_CONFIG.initial}, max: ${MEMORY_CONFIG.maximum})...`,
  );

  return new WebAssembly.Memory({
    initial: MEMORY_CONFIG.initial,
    maximum: MEMORY_CONFIG.maximum,
    shared: true,
  });
}


function insertFile(
  tree: FsTree,
  path: string,
  file: File,
): void {
  const parts = path.split("/").filter(Boolean);

  if (!parts.length) return;

  let current = tree;

  for (const part of parts.slice(0, -1)) {
    let child = current.get(part);

    if (!(child instanceof Map)) {
      child = new Map();
      current.set(part, child);
    }

    current = child;
  }

  current.set(parts[parts.length - 1], file);
}

function materializeDirectory(
  tree: FsTree,
): Map<string, File | Directory> {
  const contents = new Map<string, File | Directory>();

  for (const [name, value] of tree) {
    contents.set(
      name,
      value instanceof Map
        ? new Directory(materializeDirectory(value))
        : value,
    );
  }

  return contents;
}

async function loadSysroot(
  triple: TargetKey,
  ctx?: ConvertContext
): Promise<Map<string, File | Directory>> {
  const url = SYSROOT_TAR_URLS[`/built/rust-wasm/sysroots/${triple}.tar.gz`];

  ctx?.log(`Resolving sysroot archive for ${triple}...`);

  if (!url) {
    ctx?.log(`No sysroot archive found for ${triple}`, "error");
    throw new Error(
      `No sysroot archive found for ${triple}. ` +
      `Expected /built/rust-wasm/sysroots/${triple}.tar.gz.`,
    );
  }

  ctx?.log(`Fetching and decompressing sysroot archive for ${triple}...`);
  const response = await fetchGzip(url);
  if (!response.ok) {
    ctx?.log(`Failed fetching sysroot archive (${response.status})`, "error");
    throw new Error(
      `Failed to load sysroot archive for ${triple}: ${response.status}`,
    );
  }

  const entries = parseTar(await response.arrayBuffer());
  const tree: FsTree = new Map();
  let fileCount = 0;

  for (const item of entries) {
    if (item.type !== "file") continue;

    const normalized = item.name.replaceAll("\\", "/").replace(/^\.?\//, "");
    if (!normalized) continue;

    const sysrootPath = normalized.startsWith("lib/rustlib/")
      ? normalized
      : `lib/rustlib/${triple}/lib/${normalized}`;

    insertFile(tree, sysrootPath, new File(ownedBytes(item.data ?? new Uint8Array())));
    fileCount += 1;
  }

  ctx?.log(`Extracted ${fileCount} sysroot files for ${triple}.`);

  if (fileCount === 0) {
    ctx?.log(`Empty sysroot archive for ${triple}`, "error");
    throw new Error(`Sysroot archive for ${triple} contained no files.`);
  }

  ctx?.log(`Materializing virtual sysroot directory for ${triple}...`);
  const dir = materializeDirectory(tree);
  ctx?.log(`Sysroot ready for ${triple}.`);

  return dir;
}
function createSeekableStdio(
  ctx: ConvertContext | undefined,
  level: "debug" | "error",
  sink: number[],
) {
  let pending = "";

  const base = new ConsoleStdout((buffer) => {
    sink.push(...buffer);
    pending += decoder.decode(new Uint8Array(buffer), { stream: true });

    const lines = pending.split("\n");
    pending = lines.pop() ?? "";

    for (const line of lines) {
      if (line.length > 0) ctx?.log(line, level);
    }
  });

  // ConsoleStdout lacks fd_seek; stubbing it prevents WASI seek calls on stdout/stderr from crashing.
(base as ConsoleStdout & {
  fd_seek: (offset: bigint, whence: number) => { ret: number; offset: bigint };
}).fd_seek = (_offset, _whence) => ({ ret: 0, offset: 0n });

  const flush = () => {
    pending += decoder.decode(new Uint8Array(), { stream: false });
    if (pending.length > 0) {
      ctx?.log(pending, level);
      pending = "";
    }
  };

  return { fd: base, flush };
}

function createLineLogger(
  ctx: ConvertContext | undefined,
  level: "debug" | "error",
  sink: number[],
) {
  let pending = "";

  const logger = new ConsoleStdout((buffer) => {
    sink.push(...buffer);
    pending += decoder.decode(new Uint8Array(buffer), { stream: true });

    const lines = pending.split("\n");
    pending = lines.pop() ?? "";

    for (const line of lines) {
      if (line.length > 0) ctx?.log(line, level);
    }
  });

  const flush = () => {
    pending += decoder.decode(new Uint8Array(), { stream: false });
    if (pending.length > 0) {
      ctx?.log(pending, level);
      pending = "";
    }
  };

  return { logger, flush };
}

class RustHandler implements FormatHandler {
  public readonly name = "rust";

  public supportedFormats = [
    Formats.RUST.builder("rs").from(),

    ...Object.entries(TARGETS).map(([key, target]) =>
      target.format.builder(`${key}:exe`).to(),
    ),
  ];

  public ready = false;
  public abortable = true;

  #rustcModule?: Promise<WebAssembly.Module>;

  #sysroots = new Map<
    TargetKey,
    Promise<Map<string, File | Directory>>
  >();

  async init(): Promise<void> {
    this.ready = true;
  }

  #getRustcModule(ctx?: ConvertContext): Promise<WebAssembly.Module> {
    if (!this.#rustcModule) {
      ctx?.log("Fetching, decompressing, and compiling rustc_opt.wasm.gz...");

      this.#rustcModule = (async () => {
        const mod = await WebAssembly.compileStreaming(
          fetchGzip(rustcWasmGzUrl, "application/wasm"),
        );
        ctx?.log("Compiled rustc_opt.wasm.gz successfully.");
        return mod;
      })().catch((error: unknown) => {
        ctx?.log(`rustc WASM load/compile failed: ${String(error)}`, "error");
        this.#rustcModule = undefined;
        throw error;
      });
    } else {
      ctx?.log("Reusing cached rustc WebAssembly.Module...");
    }

    return this.#rustcModule;
  }

  #getSysroot(
    triple: TargetKey,ctx?: ConvertContext,
  ): Promise<Map<string, File | Directory>> {
    let promise = this.#sysroots.get(triple);

    if (!promise) {
      promise = loadSysroot(triple, ctx).catch((error: unknown) => {
        this.#sysroots.delete(triple);
        throw error;
      });

      this.#sysroots.set(triple, promise);
    } else {
      ctx?.log(`Reusing cached sysroot for ${triple}...`);
    }

    return promise;
  }

  async #compileFile(
    module: WebAssembly.Module,
    inputFile: FileData,
    target: TargetSpec,ctx?: ConvertContext,
  ): Promise<Uint8Array> {
    console.log("inside #compileFile",WebAssembly.Module.imports(module))
    const stdout: number[] = [];
    const stderr: number[] = [];

    const inputName =
      inputFile.name.replaceAll("\\", "/").split("/").pop() ||
      "input.rs";

    const outputName = "out.bin";

    const workContents = new Map<string, File | Directory>([
      [
        inputName,
        new File(ownedBytes(inputFile.bytes)),
      ],
    ]);

   

    const sysrootContents = await this.#getSysroot(target.triple,ctx);


    ctx?.log("Creating WASIFarm...");

const rootContents = new Map<string, File | Directory>([
  ["work", new Directory(workContents)],
  ["sysroot", new Directory(sysrootContents)],
  ["tmp", new Directory(new Map())],
]);
const stdoutLogger = createSeekableStdio(ctx, "debug", stdout);
const stderrLogger = createSeekableStdio(ctx, "error", stderr);


const farm = new WASIFarm(
  new OpenFile(new File(new Uint8Array())),stdoutLogger.fd,stderrLogger.fd,
  [new PreopenDirectory("/", rootContents)],
  { allocator_size: 100 * 1024 * 1024 },
);

ctx?.log("After WASIFarm constructor");

const args = [
  "rustc",
  "--edition=2021",
  "--target",
  target.triple,
  "--sysroot",
  "/sysroot",
  "-C",
  "panic=abort",
  "-O",
  `/work/${inputName}`,
  "-o",
  `/work/${outputName}`,
];

const worker = new Worker(
  rustWorkerUrl,
  { type: "module" },
);
let exitCode;

try {

  ctx?.log("before worker await (before rustc)");
  exitCode = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Rustc worker did not finish within 120 seconds"));
    }, 120_000);

    worker.onmessage = (event: MessageEvent) => {
      ctx?.log(`[rust worker] ${JSON.stringify(event.data)}`);

      if (event.data?.type === "done") {
        clearTimeout(timer);
        resolve(event.data.exitCode);
      } else if (event.data?.type === "error") {
        clearTimeout(timer);
        reject(new Error(event.data.error));
      }
      // "stage" messages are diagnostic; keep waiting.
    };

    worker.onerror = (event) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Rustc worker error: ${event.message} (${event.filename}:${event.lineno})`,
        ),
      );
    };

    worker.onmessageerror = () => {
      clearTimeout(timer);
      reject(new Error("Could not deserialize a message from the Rustc worker"));
    };

    ctx?.log("[rust] posting compile request to worker");
    try {
      worker.postMessage({
        wasiRef: farm.get_ref(),
        module,
        args,
      });
      ctx?.log("[rust] compile request posted");
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
  stdoutLogger.flush();
  
  stderrLogger.flush();
  if (exitCode !== 0) {
  const diagnostics = decoder.decode(new Uint8Array(stderr));
  throw new Error(
    `rustc exited with code ${exitCode}:\n${
      diagnostics || "No compiler diagnostics."
    }`,
  );
}

const output = workContents.get(outputName);
if (!(output instanceof File)) {
  const diagnostics = decoder.decode(new Uint8Array(stderr));
  throw new Error(
    `rustc exited successfully but did not create /work/${outputName}:\n${
      diagnostics || "No compiler diagnostics."
    }`,
  );
}

if (output.data.byteLength === 0) {
  throw new Error("rustc produced an empty executable.");
}

return ownedBytes(output.data);


  // Check exitCode and output file here.
} finally {
  worker.terminate();
  }
}

  async doConvert(
    inputFiles: FileData[],
    _inputFormat: FileFormat,
    outputFormat: FileFormat,
    ctx?: ConvertContext,
  ): Promise<FileData[]> {
    const [key] = outputFormat.internal.split(":");
    const target = TARGETS[key];

    if (!target) {
      throw new Error(
        `Unsupported Rust output format: ${outputFormat.internal}`,
      );
    }

    const module = await this.#getRustcModule(ctx);

    // Load the target sysroot once and reuse it for subsequent files.
    await this.#getSysroot(target.triple,ctx);

    const outputFiles: FileData[] = [];

    for (const inputFile of inputFiles) {
      await ctx?.checkpoint();

      const bytes = await this.#compileFile(
        module,
        inputFile,
        target,ctx
      );

      await ctx?.checkpoint();

      outputFiles.push({
        name: changeExt(
          inputFile.name,
          target.format.extension,
        ),
        bytes: ownedBytes(bytes),
      });
    }

    return outputFiles;
  }
}

export default RustHandler;
