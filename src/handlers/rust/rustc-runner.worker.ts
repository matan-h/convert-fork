import {
  WASIFarmAnimal,
} from "@oligami/browser_wasi_shim-threads";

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
    animal = new WASIFarmAnimal(wasiRef, args, [], {
      can_thread_spawn: true,
      thread_spawn_worker_url: new URL(
        rustThreadWorkerUrl,
        import.meta.url,
      ).href,
      thread_spawn_wasm: module,
      share_memory: { memory },
    });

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
    const { _start: start } = instance.exports;
    if (!(memory instanceof WebAssembly.Memory) || typeof start !== "function") {
      throw new Error(
        "Not a WASI command module: it needs to export memory and _start.",
      );
    }

    postStage("starting rustc");
    const exitCode = animal.start({
      exports: {
        memory,
        _start: () => start(),
      },
    });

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