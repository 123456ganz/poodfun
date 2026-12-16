import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const constantsPath = path.resolve(
  __dirname,
  '..',
  'node_modules',
  'circomlibjs',
  'src',
  'poseidon_constants.json'
);
const outPath = path.resolve(
  __dirname,
  '..',
  '..',
  'contracts',
  'src',
  'poodfun',
  'zk',
  'PoodfunPoseidonT3.sol'
);

const { C, M } = JSON.parse(fs.readFileSync(constantsPath, 'utf8'));
const c = C[1]; // t = 3 (2 inputs)
const m = M[1];
if (c.length !== 195) throw new Error('Unexpected C[1] length: ' + c.length);

const hexPad = (v) => BigInt(v).toString(16).padStart(64, '0');
const cHex = c.map(hexPad).join('');
const mLines = [];
for (let i = 0; i < 3; i++) {
  for (let j = 0; j < 3; j++) {
    mLines.push(`    uint256 internal constant M${i}${j} = 0x${hexPad(m[i][j])};`);
  }
}

const sol = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title PoodfunPoseidonT3
/// @notice Compact pure-Solidity BN254 Poseidon(2) hasher (t=3, nRoundsF=8, nRoundsP=57).
///         Matches circomlib / circomlibjs Poseidon(2) bit-for-bit, ~7 KB bytecode (EIP-170 & Sourcify exact_match).
contract PoodfunPoseidonT3 {
    uint256 internal constant F = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
${mLines.join('\n')}

    bytes internal constant C_DATA = hex"${cHex}";

    function hash(uint256 a, uint256 b) external pure returns (uint256 out) {
        bytes memory cData = C_DATA;
        assembly {
            let p := F
            if or(iszero(lt(a, p)), iszero(lt(b, p))) {
                revert(0, 0)
            }
            let s0 := 0
            let s1 := a
            let s2 := b
            let ptr := add(cData, 0x20)

            for { let r := 0 } lt(r, 65) { r := add(r, 1) } {
                s0 := addmod(s0, mload(ptr), p)
                s1 := addmod(s1, mload(add(ptr, 0x20)), p)
                s2 := addmod(s2, mload(add(ptr, 0x40)), p)
                ptr := add(ptr, 0x60)

                // pow5(s0)
                let t0 := mulmod(s0, s0, p)
                s0 := mulmod(mulmod(t0, t0, p), s0, p)

                // Full rounds: r < 4 || r >= 61
                if or(lt(r, 4), iszero(lt(r, 61))) {
                    let t1 := mulmod(s1, s1, p)
                    s1 := mulmod(mulmod(t1, t1, p), s1, p)
                    let t2 := mulmod(s2, s2, p)
                    s2 := mulmod(mulmod(t2, t2, p), s2, p)
                }

                let n0 := addmod(addmod(mulmod(M00, s0, p), mulmod(M01, s1, p), p), mulmod(M02, s2, p), p)
                let n1 := addmod(addmod(mulmod(M10, s0, p), mulmod(M11, s1, p), p), mulmod(M12, s2, p), p)
                let n2 := addmod(addmod(mulmod(M20, s0, p), mulmod(M21, s1, p), p), mulmod(M22, s2, p), p)
                s0 := n0
                s1 := n1
                s2 := n2
            }
            out := s0
        }
    }
}
`;

fs.writeFileSync(outPath, sol);
console.log('Generated compact PoodfunPoseidonT3.sol (' + sol.length + ' chars)');
