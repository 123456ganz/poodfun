import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as snarkjs from 'snarkjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const buildDir = path.join(rootDir, 'build');
const contractsZkDir = path.resolve(rootDir, '..', 'contracts', 'src', 'poodfun', 'zk');
const webZkDir = path.resolve(rootDir, '..', 'web', 'public', 'zk');

fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(contractsZkDir, { recursive: true });
fs.mkdirSync(webZkDir, { recursive: true });

const circomBin = path.join(
  rootDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'circom2.cmd' : 'circom2'
);

console.log('1) Compiling hardened shielded_claim.circom (depth 16 = 65,536 leaves)...');
execFileSync(
  process.platform === 'win32' ? 'cmd.exe' : circomBin,
  process.platform === 'win32'
    ? ['/c', circomBin, 'shielded_claim.circom', '--r1cs', '--wasm', '--sym', '-o', 'build']
    : ['shielded_claim.circom', '--r1cs', '--wasm', '--sym', '-o', 'build'],
  { cwd: rootDir, stdio: 'inherit' }
);

const r1csPath = path.join(buildDir, 'shielded_claim.r1cs');
const r1csInfo = await snarkjs.r1cs.info(r1csPath);
console.log(`   R1CS constraints: ${r1csInfo.nConstraints}, wires: ${r1csInfo.nVars}, public inputs: ${r1csInfo.nPubInputs}`);

let power = 13;
while ((1 << power) < r1csInfo.nConstraints + r1csInfo.nPubInputs + 64) {
  power += 1;
}
console.log(`2) Running Powers of Tau (pot${power}, 2^${power} = ${1 << power})...`);

const pot0 = path.join(buildDir, `pot${power}_0000.ptau`);
const pot1 = path.join(buildDir, `pot${power}_0001.ptau`);
const pot2 = path.join(buildDir, `pot${power}_0002.ptau`);
const potFinal = path.join(buildDir, `pot${power}_final.ptau`);

if (!fs.existsSync(potFinal)) {
  const curve = await snarkjs.curves.getCurveFromName('bn128');
  await snarkjs.powersOfTau.newAccumulator(curve, power, pot0);
  await snarkjs.powersOfTau.contribute(pot0, pot1, 'poodfun-v3.1-phase1-c1', crypto.randomBytes(64).toString('hex'));
  await snarkjs.powersOfTau.contribute(pot1, pot2, 'poodfun-v3.1-phase1-c2', crypto.randomBytes(64).toString('hex'));
  await snarkjs.powersOfTau.preparePhase2(pot2, potFinal);
  for (const tmp of [pot0, pot1, pot2]) {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

const zkey0 = path.join(buildDir, 'shielded_claim_0000.zkey');
const zkey1 = path.join(buildDir, 'shielded_claim_0001.zkey');
const zkeyFinal = path.join(buildDir, 'shielded_claim_final.zkey');

console.log('3) Generating Groth16 zkey (Phase 2 multi-round + beacon)...');
await snarkjs.zKey.newZKey(r1csPath, potFinal, zkey0);
await snarkjs.zKey.contribute(zkey0, zkey1, 'poodfun-v3.1-phase2-c1', crypto.randomBytes(64).toString('hex'));
await snarkjs.zKey.beacon(
  zkey1,
  zkeyFinal,
  'poodfun-v3.1-testnet-beacon',
  crypto.randomBytes(32).toString('hex'),
  10
);
for (const tmp of [zkey0, zkey1]) {
  if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
}

console.log('4) Exporting verification key & canonical-hardened Solidity verifier...');
const vkey = await snarkjs.zKey.exportVerificationKey(zkeyFinal);
const vkeyPath = path.join(buildDir, 'verification_key.json');
fs.writeFileSync(vkeyPath, JSON.stringify(vkey, null, 2));

const templates = {
  groth16: fs.readFileSync(
    path.join(rootDir, 'node_modules', 'snarkjs', 'templates', 'verifier_groth16.sol.ejs'),
    'utf8'
  ),
};
let solidityVerifier = await snarkjs.zKey.exportSolidityVerifier(zkeyFinal, templates);

// Standardize pragma, contract name, and harden pA[1] < q canonical base-field check (Audit L-03)
solidityVerifier = solidityVerifier
  .replace(/pragma solidity >=0\.7\.0 <0\.9\.0;/g, 'pragma solidity ^0.8.26;')
  .replace(/contract Groth16Verifier/g, 'contract Groth16ShieldedClaimVerifier')
  .replace(
    'mstore(add(_pPairing, 32), mod(sub(q, calldataload(add(pA, 32))), q))',
    'let pAy := calldataload(add(pA, 32))\n                if iszero(lt(pAy, q)) { mstore(0, 0) return(0, 0x20) }\n                mstore(add(_pPairing, 32), mod(sub(q, pAy), q))'
  );

if (!solidityVerifier.includes('iszero(lt(pAy, q))')) {
  throw new Error('Failed to inject canonical pAy < q check into Groth16ShieldedClaimVerifier.sol');
}

const verifierOutPath = path.join(contractsZkDir, 'Groth16ShieldedClaimVerifier.sol');
fs.writeFileSync(verifierOutPath, solidityVerifier);

const wasmSrc = path.join(buildDir, 'shielded_claim_js', 'shielded_claim.wasm');
fs.copyFileSync(wasmSrc, path.join(webZkDir, 'shielded_claim.wasm'));
fs.copyFileSync(zkeyFinal, path.join(webZkDir, 'shielded_claim_final.zkey'));
fs.copyFileSync(vkeyPath, path.join(webZkDir, 'verification_key.json'));

const wasmSize = (fs.statSync(path.join(webZkDir, 'shielded_claim.wasm')).size / 1024).toFixed(1);
const zkeySize = (fs.statSync(path.join(webZkDir, 'shielded_claim_final.zkey')).size / 1024).toFixed(1);

console.log('');
console.log('=== Poodfun v3.1.0 Hardened ZK Circuit Build Complete ===');
console.log(`Verifier : ${verifierOutPath}`);
console.log(`WASM     : ${path.join(webZkDir, 'shielded_claim.wasm')} (${wasmSize} KB)`);
console.log(`ZKEY     : ${path.join(webZkDir, 'shielded_claim_final.zkey')} (${zkeySize} KB)`);
process.exit(0);
