import {
  WASIFarmAnimal,
} from "@oligami/browser_wasi_shim-threads";
// import backgroundWorkerUrl from
//   "../../node_modules/@oligami/browser_wasi_shim-threads/dist/worker_background_worker.min.js?url";

import rustThreadWorkerUrl from "./rust-thread.worker.ts?worker&url";

type Input = {
  wasiRef: ConstructorParameters<typeof WASIFarmAnimal>[0];
  module: WebAssembly.Module;
  args: string[];
};

const postStage = (stage: string) => {
  globalThis.postMessage({ type: "stage", stage });
};

let animal: WASIFarmAnimal | undefined;

globalThis.onmessage = async (event: MessageEvent<Input>) => {
  try {
    postStage("request received");

    const { wasiRef, module, args } = event.data;
    const memory = new WebAssembly.Memory({
      initial: 399,
      maximum: 16384,
      shared: true,
    });

    postStage("constructing WASIFarmAnimal");
    animal = new WASIFarmAnimal(wasiRef, args, ["TMPDIR=/tmp", "TMP=/tmp", "TEMP=/tmp"], {
      can_thread_spawn: true,
      thread_spawn_worker_url: new URL(
        rustThreadWorkerUrl,
        import.meta.url,
      ).href,
      thread_spawn_wasm: module,
      share_memory: { memory },
    });
    postStage("WASIFarmAnimal constructed");

    postStage("waiting for background worker");
    await animal.wait_worker_background_worker();
    postStage("background worker ready");

    postStage("instantiating rustc module");
    const instance = await WebAssembly.instantiate(module, {
      env: { memory },
      wasi: animal.wasiThreadImport,
      wasi_snapshot_preview1: animal.wasiImport,
    });
    postStage("rustc module instantiated");

    postStage("starting rustc");
    const exitCode = animal.start(instance);
    postStage(`rustc returned with exit code ${exitCode}`);

    globalThis.postMessage({ type: "done", exitCode });
  } catch (error) {
    globalThis.postMessage({
      type: "error",
      error: error instanceof Error
        ? error.stack ?? error.message
        : String(error),
    });
  } finally {
    animal?.destroy();
  }
};