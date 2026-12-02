import { thread_spawn_on_worker } from "@oligami/browser_wasi_shim-threads";

globalThis.onmessage = async (event: MessageEvent) => {
  try {
    await thread_spawn_on_worker(
      event.data,
      async (threadModule, imports) => {
        return WebAssembly.instantiate(threadModule, imports);
      },
      () => {},
    );
  } catch (error) {
    console.error("Rust WASI thread initialization failed:", error);
  }
};