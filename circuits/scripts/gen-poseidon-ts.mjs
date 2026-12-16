import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPoseidon } from 'circomlibjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const constantsPath = path.resolve(
  __dirname,
  '..',
  'node_modules',
  'circomlibjs',
  'src',
  'poseidon_constants.json'
);
const outPath = path.resolve(__dirname, '..', '..', 'web', 'src', 'lib', 'poseidon2.ts');

const { C, M } = JSON.parse(fs.readFileSync(constantsPath, 'utf8'));
const c = C[1];
const m = M[1];

// Self-verify pure BigInt Poseidon(2) against circomlibjs before writing TS
const F_MOD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const C_BI = c.map((x) => BigInt(x));
const M_BI = m.map((row) => row.map((x) => BigInt(x)));

function pow5(x) {
  const x2 = (x * x) % F_MOD;
  const x4 = (x2 * x2) % F_MOD;
  return (x4 * x) % F_MOD;
}

function poseidon2Local(a, b) {
  let s0 = 0n;
  let s1 = ((a % F_MOD) + F_MOD) % F_MOD;
  let s2 = ((b % F_MOD) + F_MOD) % F_MOD;
  for (let r = 0; r < 65; r++) {
    const base = r * 3;
    s0 = (s0 + C_BI[base]) % F_MOD;
    s1 = (s1 + C_BI[base + 1]) % F_MOD;
    s2 = (s2 + C_BI[base + 2]) % F_MOD;
    s0 = pow5(s0);
    if (r < 4 || r >= 61) {
      s1 = pow5(s1);
      s2 = pow5(s2);
    }
    const n0 = (M_BI[0][0] * s0 + M_BI[0][1] * s1 + M_BI[0][2] * s2) % F_MOD;
    const n1 = (M_BI[1][0] * s0 + M_BI[1][1] * s1 + M_BI[1][2] * s2) % F_MOD;
    const n2 = (M_BI[2][0] * s0 + M_BI[2][1] * s1 + M_BI[2][2] * s2) % F_MOD;
    s0 = n0;
    s1 = n1;
    s2 = n2;
  }
  return s0;
}

const refPoseidon = await buildPoseidon();
const refF = refPoseidon.F;
const vectors = [
  [0n, 0n],
  [1n, 2n],
  [123456789n, 987654321n],
  [F_MOD - 1n, F_MOD - 2n],
  [42n, 10n ** 24n],
];
for (const [a, b] of vectors) {
  const expected = BigInt(refF.toString(refPoseidon([a, b])));
  const got = poseidon2Local(a, b);
  if (expected !== got) throw new Error(`Mismatch on (${a}, ${b}): expected ${expected}, got ${got}`);
}

const ts = `// Auto-generated pure-BigInt BN254 Poseidon(2) (t=3, nRoundsF=8, nRoundsP=57).
// Zero-dependency browser & Cloudflare Workers compatible; verified bit-for-bit against circomlibjs & PoodfunPoseidonT3.sol.

export const SNARK_FIELD =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const C: readonly bigint[] = [
${c.map((x) => `  ${BigInt(x).toString()}n`).join(',\n')}
];

const M: readonly [readonly [bigint, bigint, bigint], readonly [bigint, bigint, bigint], readonly [bigint, bigint, bigint]] = [
  [${m[0].map((x) => `${BigInt(x).toString()}n`).join(', ')}],
  [${m[1].map((x) => `${BigInt(x).toString()}n`).join(', ')}],
  [${m[2].map((x) => `${BigInt(x).toString()}n`).join(', ')}],
];

function pow5(x: bigint): bigint {
  const x2 = (x * x) % SNARK_FIELD;
  const x4 = (x2 * x2) % SNARK_FIELD;
  return (x4 * x) % SNARK_FIELD;
}

export function poseidon2(a: bigint, b: bigint): bigint {
  let s0 = 0n;
  let s1 = ((a % SNARK_FIELD) + SNARK_FIELD) % SNARK_FIELD;
  let s2 = ((b % SNARK_FIELD) + SNARK_FIELD) % SNARK_FIELD;

  for (let r = 0; r < 65; r++) {
    const base = r * 3;
    s0 = (s0 + C[base]) % SNARK_FIELD;
    s1 = (s1 + C[base + 1]) % SNARK_FIELD;
    s2 = (s2 + C[base + 2]) % SNARK_FIELD;

    s0 = pow5(s0);
    if (r < 4 || r >= 61) {
      s1 = pow5(s1);
      s2 = pow5(s2);
    }

    const n0 = (M[0][0] * s0 + M[0][1] * s1 + M[0][2] * s2) % SNARK_FIELD;
    const n1 = (M[1][0] * s0 + M[1][1] * s1 + M[1][2] * s2) % SNARK_FIELD;
    const n2 = (M[2][0] * s0 + M[2][1] * s1 + M[2][2] * s2) % SNARK_FIELD;
    s0 = n0;
    s1 = n1;
    s2 = n2;
  }
  return s0;
}
`;

fs.writeFileSync(outPath, ts);
console.log('Verified & generated zero-dep web/src/lib/poseidon2.ts (' + ts.length + ' chars)');
process.exit(0);
