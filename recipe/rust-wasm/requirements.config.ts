import type { RequirementsConfig } from "scripts/build/types";

const BASE_RELEASE_URL = "https://github.com/oligamiq/rust_wasm/releases/download/v0.2.1-release";

export default [
  {
    name: "rustc-wasm",
    url: `${BASE_RELEASE_URL}/rustc_opt.wasm.tar.gz`,
    hash: ["sha256", "07f4f72c1a2a52f58fc527b906b62c9d921e295795280e635fb581c9c63c904b"],
  },
  {
    name: "llvm-wasm",
    url: `${BASE_RELEASE_URL}/llvm_raw.wasm.tar.gz`,
    hash: ["sha256", "a32a43d5a177ca0f59b23ce70d7cbb573d4defbb003914fb1ac48138583e3626"],
  },
  {
    name: "rust-src",
    url: `${BASE_RELEASE_URL}/rust-src.tar.gz`,
    hash: ["sha256", "ae85344351370572e0a16572e0e2cddd09d18500b032192d4e843dd5422af47b"],
  },
  {
    name: "sysroot-wasm32-wasip1",
    url: `${BASE_RELEASE_URL}/wasm32-wasip1.tar.gz`,
    hash: ["sha256", "a660c3c68ce778d9842646c8921cfa81ad316f5568c7896e7dc5dd50c6d8d0f4"],
  },
  {
    name: "sysroot-x86_64-linux-musl",
    url: `${BASE_RELEASE_URL}/x86_64-unknown-linux-musl.tar.gz`,
    hash: ["sha256", "33bb63ec88027cae86e1ffcb7067eeb8fb0b9cf1964f459cf5abcf7c518b7650"],
  },
] satisfies RequirementsConfig;