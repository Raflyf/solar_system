/**
 * Pemuatan inti Rust/WASM (v2/rust-core).
 *
 * Kontrak memori: modul mengekspor memori linearnya sendiri. JS meminta
 * buffer lewat `sol_alloc`, Rust menulis hasilnya, JS membaca lewat typed
 * array atas `memory.buffer` (selalu dibuat ulang per panggilan karena
 * buffer bisa terlepas bila memori tumbuh). Buffer tetap dialokasikan
 * sekali; buffer sabuk dialokasikan sementara lalu disalin & dibebaskan.
 *
 * Bila WASM gagal dimuat (mis. browser lama), pemanggil memakai
 * implementasi TypeScript yang setara di astro.ts.
 */
import wasmUrl from './wasm/solarium_core.wasm?url';

export interface CoreApi {
  version: number;
  planets(daysSinceJ2000: number, out: Float64Array): void;
  moons(daysSinceJ2000: number, out: Float32Array): void;
  comet(daysSinceJ2000: number, perihelionDays: number, out: Float64Array): void;
  belt(count: number, seed: number): Float32Array;
  dispose(): void;
}

interface WasmExports {
  memory: WebAssembly.Memory;
  sol_version(): number;
  sol_alloc(n: number): number;
  sol_dealloc(p: number, n: number): void;
  sol_planets(days: number, out: number): void;
  sol_moons(days: number, out: number): void;
  sol_comet(days: number, periDays: number, out: number): void;
  sol_belt(seed: bigint, count: number, out: number): void;
}

export async function loadCore(): Promise<CoreApi | null> {
  try {
    const res = await fetch(wasmUrl);
    if (!res.ok) throw new Error(`wasm ${res.status}`);
    const bytes = await res.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const ex = instance.exports as unknown as WasmExports;
    const version = ex.sol_version();
    if (version !== 1) throw new Error(`versi wasm tidak dikenal: ${version}`);
    const mem = ex.memory;
    const pPlanets = ex.sol_alloc(24 * 8);
    const pMoons = ex.sol_alloc(48 * 4);
    const pComet = ex.sol_alloc(3 * 8);
    return {
      version,
      planets(days, out) {
        ex.sol_planets(days, pPlanets);
        out.set(new Float64Array(mem.buffer, pPlanets, 24));
      },
      moons(days, out) {
        ex.sol_moons(days, pMoons);
        out.set(new Float32Array(mem.buffer, pMoons, 48));
      },
      comet(days, peri, out) {
        ex.sol_comet(days, peri, pComet);
        out.set(new Float64Array(mem.buffer, pComet, 3));
      },
      belt(count, seed) {
        const n = count * 5 * 4;
        const p = ex.sol_alloc(n);
        try {
          ex.sol_belt(BigInt(Math.trunc(seed) >>> 0), count, p);
          return new Float32Array(mem.buffer, p, count * 5).slice();
        } finally {
          ex.sol_dealloc(p, n);
        }
      },
      dispose() {
        ex.sol_dealloc(pPlanets, 24 * 8);
        ex.sol_dealloc(pMoons, 48 * 4);
        ex.sol_dealloc(pComet, 3 * 8);
      },
    };
  } catch (err) {
    console.warn('[solarium] inti WASM tidak termuat, memakai ephemeris TypeScript:', err);
    return null;
  }
}
