// The tiny module both boxes try (test/box-browser.test.ts): `(func (export "f") (result i32) i32.const 42)`.
export const BYTES = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11]);

/** "ran 42", "csp" when the policy refused to compile it, or what else went wrong. */
export async function tryWasm() {
  try {
    const { instance } = await WebAssembly.instantiate(BYTES);
    return `ran ${instance.exports.f()}`;
  } catch (err) {
    return /content security policy|wasm-unsafe-eval/i.test(String(err?.message ?? err)) ? "csp" : `failed: ${err}`;
  }
}
