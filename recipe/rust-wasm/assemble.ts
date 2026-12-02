import { cp, mkdir } from "fs/promises";
import { join } from "path";

const OUT_DIR = process.env.OUT_DIR!;
const REQS_DIR = process.env.REQUIREMENTS_DIR!;

await mkdir(OUT_DIR, { recursive: true });
await mkdir(join(OUT_DIR, "sysroots"), { recursive: true });

await cp(join(REQS_DIR, "rustc-wasm"), join(OUT_DIR, "rustc"), { recursive: true });
await cp(join(REQS_DIR, "llvm-wasm"), join(OUT_DIR, "llvm"), { recursive: true });
await cp(join(REQS_DIR, "rust-src"), join(OUT_DIR, "rust-src"), { recursive: true });
await cp(join(REQS_DIR, "sysroot-wasm32-wasip1"), join(OUT_DIR, "sysroots", "wasm32-wasip1"), {
  recursive: true,
});
await cp(
  join(REQS_DIR, "sysroot-x86_64-linux-musl"),
  join(OUT_DIR, "sysroots", "x86_64-unknown-linux-musl"),
  { recursive: true },
);