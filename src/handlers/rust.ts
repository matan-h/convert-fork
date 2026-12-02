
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
  WASIFarmAnimal,
} from "@oligami/browser_wasi_shim-threads";

import rustcWasmUrl from "built/rust-wasm/rustc/rustc_opt.wasm?url";
import rustThreadWorkerUrl from "./rust-thread.worker.ts?worker&url";
import rustWorkerUrl from "./rustc-runner.worker.ts?worker&url";

import worker_background_worker_url from
  "../../node_modules/@oligami/browser_wasi_shim-threads/dist/worker_background_worker.min.js?url";

const resolvedBackgroundWorkerUrl = new URL(
  worker_background_worker_url,
  import.meta.url,
).href;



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

// Vite emits URLs for the files extracted by the build script.
// The contents themselves are fetched lazily when a target is selected.
const SYSROOT_ASSETS = import.meta.glob(
  "/built/rust-wasm/sysroots/**/*",
  {
    eager: true,
    query: "?url",
    import: "default",
  },
) as Record<string, string>;
console.error(SYSROOT_ASSETS)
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
  const marker = `/sysroots/${triple}/`;

  ctx?.log(`Resolving sysroot assets for ${triple}...`);

  const assets = Object.entries(SYSROOT_ASSETS)
    .map(([path, url]) => {
      const normalized = path.replaceAll("\\", "/");
      const index = normalized.indexOf(marker);

      if (index === -1) return undefined;

      const relativePath = normalized.slice(index + marker.length);
      if (!relativePath.length) return undefined;

      const sysrootPath = relativePath.startsWith("lib/rustlib/")
        ? relativePath
        : `lib/rustlib/${triple}/lib/${relativePath}`;

      return {
        path: sysrootPath,
        url,
      };
    })
    .filter(
      (asset): asset is { path: string; url: string } =>
        asset !== undefined,
    );
  ctx?.log(`Found ${assets.length} sysroot entries for ${triple}.`);

  if (!assets.length) {
    ctx?.log(`No build assets found for sysroot ${triple}`, "error");
    throw new Error(
      `No build assets found for sysroot ${triple}. ` +
      "Check the Vite asset glob and build output.",
    );
  }

  const tree: FsTree = new Map();
  let completed = 0;

  ctx?.log(`Fetching ${assets.length} sysroot files for ${triple}...`);

  await Promise.all(
    assets.map(async ({ path, url }) => {
      const response = await fetch(url);

      if (!response.ok) {
        ctx?.log(`Failed fetching ${path} (${response.status})`, "error");
        throw new Error(
          `Failed to load sysroot file ${path}: ${response.status}`,
        );
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      insertFile(tree, path, new File(bytes));

      completed += 1;
      if (completed === assets.length || completed % 10 === 0) {
        ctx?.log(`Fetched ${completed}/${assets.length} sysroot files (${triple}).`);
      }
    }),
  );

  if (!assets.some(({ path }) => path.endsWith(".rlib"))) {
    ctx?.log(`Missing .rlib files in sysroot for ${triple}`, "error");
    throw new Error(
      `Invalid sysroot layout for ${triple}. ` +
      `Expected .rlib files under /built/rust-wasm/sysroots/${triple}/.`,
    );
  }

  ctx?.log(`Materializing virtual sysroot directory for ${triple}...`);
  const dir = materializeDirectory(tree);
  ctx?.log(`Sysroot ready for ${triple}.`);

  return dir;
}
function createLineLogger(
  ctx: ConvertContext | undefined,
  level: "debug" | "error",
  sink: number[],
): ConsoleStdout {
  let pending = "";

  return new ConsoleStdout((buffer) => {
    sink.push(...buffer);
    if (!ctx) return;

    pending += decoder.decode(new Uint8Array(buffer), { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";

    for (const line of lines) {
      if (line.length > 0) ctx.log(line, level);
    }
  });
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
      ctx?.log("Fetching and compiling rustc_opt.wasm...");

      this.#rustcModule = (async () => {
        const response = await fetch(rustcWasmUrl);

        if (!response.ok) {
          ctx?.log(`Failed to load rustc WASM (${response.status})`, "error");
          throw new Error(
            `Failed to load rustc WASM: ${response.status}`,
          );
        }

        ctx?.log("Downloaded rustc_opt.wasm, compiling WebAssembly.Module...");
        const mod = await WebAssembly.compile(
          await response.arrayBuffer(),
        );
        ctx?.log("Compiled rustc_opt.wasm successfully.");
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

    const workDirectory = new PreopenDirectory(
      "/work",
      workContents,
    );

    const sysrootContents = await this.#getSysroot(target.triple,ctx);

    const sysrootDirectory = new PreopenDirectory(
      "/sysroot",
      sysrootContents,
    );

    ctx?.log("Creating WASIFarm...");

const rootContents = new Map<string, File | Directory>([
  ["work", new Directory(workContents)],
  ["sysroot", new Directory(sysrootContents)],
  ["tmp", new Directory(new Map())],
]);

const farm = new WASIFarm(
  new OpenFile(new File(new Uint8Array())),
  createLineLogger(ctx, "debug", stdout),
  createLineLogger(ctx, "error", stderr),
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
    

    // const exitCode = await new Promise<number>((resolve, reject) => {
    //   worker.onmessage = (event: MessageEvent<
    //     { type: "done"; exitCode: number } |
    //     { type: "error"; error: string }
    //   >) => {
    //     if (event.data.type === "done") resolve(event.data.exitCode);
    //     else reject(new Error(event.data.error));
    //   };

    //   worker.onerror = (event) => reject(new Error(event.message));

    //   worker.postMessage({
    //     wasiRef: farm.get_ref(),
    //     module,
    //     args,
    //     threadWorkerUrl: rustThreadWorkerUrl,
    //     backgroundWorkerUrl,
    //   });
    // });

    //  const worker = new Worker(rustWorkerUrl, { type: "module" });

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
        threadWorkerUrl: rustThreadWorkerUrl,
        backgroundWorkerUrl: resolvedBackgroundWorkerUrl
        // backgroundWorkerUrl,
      });
      ctx?.log("[rust] compile request posted");
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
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
