export const ZKP_WASM_URL = "/zkp/LifeInsuranceEligibility.wasm";
export const ZKP_ZKEY_URL = "/zkp/LifeInsuranceEligibility_final.zkey";

/**
 * Generates a cryptographically secure 128-bit random salt as a decimal string
 * so every eligibility proof produces a fresh, unlinkable Poseidon nullifier.
 */
export function generateSecretSalt() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }
  return (value === 0n ? 1n : value).toString();
}

/**
 * Converts a 20-byte Ethereum wallet address into its 160-bit BN254 field decimal string.
 */
export function addressToField(walletAddress) {
  if (!walletAddress || !/^0x[a-fA-F0-9]{40}$/.test(walletAddress)) {
    throw new Error("A connected Ethereum wallet address is required to bind the proof.");
  }
  return BigInt(walletAddress).toString();
}

/**
 * Converts snarkjs Groth16 output into Solidity calldata tuples (with Fq2 swap on pi_b).
 */
export function formatGroth16Calldata(proof, publicSignals) {
  return {
    a: [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])],
    b: [
      [BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
      [BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
    ],
    c: [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])],
    publicSignals: publicSignals.map((signal) => BigInt(signal)),
  };
}

/**
 * Runs Circom witness generation and Groth16 proving entirely in the browser.
 */
export async function generateEligibilityProof(circuitInput) {
  const snarkjs = await import("snarkjs");
  const start = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    circuitInput,
    ZKP_WASM_URL,
    ZKP_ZKEY_URL
  );
  const proveMs = Math.max(1, Math.round(performance.now() - start));
  return { proof, publicSignals, proveMs };
}
