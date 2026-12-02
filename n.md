How is the converter worker created?

We'll use the installed @oligami/browser_wasi_shim-threads 0.5.0 API, not introduce another runtime.

One important constraint: the compiler must use shared memory, and your deployment must have COOP/COEP headers enabled. The threading package explicitly requires cross-origin isolation. 

npm
+1

1. Add rust-thread.worker.ts
Place this alongside RustHandler.ts.


typescript

import { thread_spawn_on_worker } from "@oligami/browser_wasi_shim-threads";

self.addEventListener("message", (event) => {
  void thread_spawn_on_worker(event.data).catch((error: unknown) => {
    console.error("Rust WASI thread initialization failed:", error);
  });
});
This worker delegates thread initialization to the package. It does not implement WASI or WebAssembly threading itself.

2. Replace RustHandler.ts
The implementation below uses:

Your existing compiler asset.

Your existing two sysroot assets.

A shared WASI filesystem.

The package's thread-enabled WASI runtime.

Your existing conversion API.


typescript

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
  worker_background_worker_url,
} from "@oligami/browser_wasi_shim-threads";

import rustcWasmUrl from "built/rust-wasm/rustc/rustc_opt.wasm?url";
import rustThreadWorkerUrl from "./rust-thread.worker.ts?worker&url";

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
  "built/rust-wasm/sysroots/**/*",
  {
    eager: true,
    query: "?url",
    import: "default",
  },
) as Record<string, string>;

// The memory minimum is based on the existing rustc memory
// configuration. Keep this consistent with the compiler module.
const MEMORY_CONFIG = {
  initial: 399,
  maximum: 16384,
} as const;

type FsTree = Map<string, File | FsTree>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function createSharedMemory(): WebAssembly.Memory {
  if (
    typeof SharedArrayBuffer === "undefined" ||
    !globalThis.crossOriginIsolated
  ) {
    throw new Error(
      "Rust compilation requires cross-origin isolation. " +
      "Configure COOP and COEP headers to enable SharedArrayBuffer.",
    );
  }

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
): Promise<Map<string, File | Directory>> {
  const marker = `/sysroots/${triple}/`;

  const assets = Object.entries(SYSROOT_ASSETS)
    .map(([path, url]) => {
      const normalized = path.replaceAll("\\", "/");
      const index = normalized.indexOf(marker);

      if (index === -1) return undefined;

      return {
        path: normalized.slice(index + marker.length),
        url,
      };
    })
    .filter(
      (asset): asset is { path: string; url: string } =>
        asset !== undefined && asset.path.length > 0,
    );

  if (!assets.length) {
    throw new Error(
      `No build assets found for sysroot ${triple}. ` +
      "Check the Vite asset glob and build output.",
    );
  }

  const tree: FsTree = new Map();

  await Promise.all(
    assets.map(async ({ path, url }) => {
      const response = await fetch(url);

      if (!response.ok) {
        throw new Error(
          `Failed to load sysroot file ${path}: ${response.status}`,
        );
      }

      const bytes = new Uint8Array(await response.arrayBuffer());

      insertFile(tree, path, new File(bytes));
    }),
  );

  const expectedLibPrefix = `lib/rustlib/${triple}/lib/`;

  if (
    !assets.some(({ path }) => path.startsWith(expectedLibPrefix))
  ) {
    throw new Error(
      `Invalid sysroot layout for ${triple}. ` +
      `Expected ${expectedLibPrefix} to exist.`,
    );
  }

  return materializeDirectory(tree);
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

  #getRustcModule(): Promise<WebAssembly.Module> {
    this.#rustcModule ??= (async () => {
      const response = await fetch(rustcWasmUrl);

      if (!response.ok) {
        throw new Error(
          `Failed to load rustc WASM: ${response.status}`,
        );
      }

      return WebAssembly.compile(
        await response.arrayBuffer(),
      );
    })().catch((error: unknown) => {
      this.#rustcModule = undefined;
      throw error;
    });

    return this.#rustcModule;
  }

  #getSysroot(
    triple: TargetKey,
  ): Promise<Map<string, File | Directory>> {
    let promise = this.#sysroots.get(triple);

    if (!promise) {
      promise = loadSysroot(triple).catch((error: unknown) => {
        this.#sysroots.delete(triple);
        throw error;
      });

      this.#sysroots.set(triple, promise);
    }

    return promise;
  }

  async #compileFile(
    module: WebAssembly.Module,
    inputFile: FileData,
    target: TargetSpec,
  ): Promise<Uint8Array> {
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

    const sysrootContents = await this.#getSysroot(target.triple);

    const sysrootDirectory = new PreopenDirectory(
      "/sysroot",
      sysrootContents,
    );

    const farm = new WASIFarm(
      new OpenFile(new File(new Uint8Array())),
      new ConsoleStdout((buffer) => {
        stdout.push(...buffer);
      }),
      new ConsoleStdout((buffer) => {
        stderr.push(...buffer);
      }),
      [
        workDirectory,
        sysrootDirectory,
      ],
    );

    let animal: WASIFarmAnimal | undefined;

    try {
      const memory = createSharedMemory();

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

      animal = new WASIFarmAnimal(
        farm.get_ref(),
        args,
        [],
        {
          can_thread_spawn: true,
          thread_spawn_worker_url: rustThreadWorkerUrl,
          thread_spawn_wasm: module,
          worker_background_worker_url,
          share_memory: {
            env: memory,
          },
        },
      );

      let instance: WebAssembly.Instance;

      try {
        instance = await WebAssembly.instantiate(module, {
          env: {
            memory,
          },

          wasi: animal.wasiThreadImport,

          wasi_snapshot_preview1: animal.wasiImport,
        });
      } catch (error) {
        throw new Error(
          `Failed to instantiate rustc for ${target.triple}: ` +
          `${String(error)}`,
        );
      }

      let exitCode: number;

      try {
        exitCode = animal.start(instance);
      } catch (error) {
        const output = decoder.decode(new Uint8Array(stderr));
        const log = decoder.decode(new Uint8Array(stdout));

        throw new Error(
          `Rust compilation failed (${target.triple}):\n` +
          `${output || log || String(error)}`,
        );
      }

      if (exitCode !== 0) {
        const output = decoder.decode(new Uint8Array(stderr));
        const log = decoder.decode(new Uint8Array(stdout));

        throw new Error(
          `rustc exited with code ${exitCode}:\n` +
          `${output || log || "No compiler diagnostics."}`,
        );
      }

      const output = workContents.get(outputName);

      if (!(output instanceof File)) {
        const outputLog = decoder.decode(new Uint8Array(stderr));
        const log = decoder.decode(new Uint8Array(stdout));

        throw new Error(
          `rustc did not produce ${outputName}:\n` +
          `${outputLog || log || "No compiler output."}`,
        );
      }

      if (output.data.byteLength === 0) {
        throw new Error("rustc produced an empty executable.");
      }

      return ownedBytes(output.data);
    } finally {
      animal?.destroy();
      farm.destroy();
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

    const module = await this.#getRustcModule();

    // Load the target sysroot once and reuse it for subsequent files.
    await this.#getSysroot(target.triple);

    const outputFiles: FileData[] = [];

    for (const inputFile of inputFiles) {
      await ctx?.checkpoint();

      const bytes = await this.#compileFile(
        module,
        inputFile,
        target,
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
3. Two things to check before running
A. Cancellation

Change:


ts
public abortable = true;
to:


ts
public abortable = false;
Initially, the compiler executes synchronously inside the converter worker. We can check cancellation between files, but cannot reliably interrupt an ongoing compilation.

B. Browser compatibility

The threading package requires:

SharedArrayBuffer

Atomics

Atomics.waitAsync support (or its polyfill)

Cross-origin isolation

Its documentation also warns about browser compatibility, particularly Firefox. 

npm

4. First test
Create this Rust source file:


rust
fn main() {
    println!("Hello from Rust!");
}
Try converting it to both:

wasm:exe

x86-64-linux:exe

Expected output signatures:

Target

Expected signature

WASM

00 61 73 6D

ELF

7F 45 4C 46

5. What I want to verify
There are three particularly important integration points in this first implementation:

Whether WASIFarmAnimal correctly initializes the compiler with the shared memory and thread spawner.

Whether the worker URL generated by Vite works when nested inside the existing converter worker.

Whether the extracted sysroot has the expected lib/rustlib/{target}/lib layout.

The Rust toolchain documentation supports -C panic=abort with its abort-enabled target sysroots. 

GitHub

One qualification: I haven't run this against your local installation, so treat it as the first implementation to compile and test, not as a verified working build. In particular, the threading constructor and worker initialization need runtime validation.

Send me the first TypeScript errors from bun run check, or the browser worker error if it compiles. We'll fix the actual integration issues rather than redesigning the handler prematurely.

