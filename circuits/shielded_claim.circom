pragma circom 2.1.6;

include "node_modules/circomlib/circuits/poseidon.circom";
include "node_modules/circomlib/circuits/bitify.circom";
include "node_modules/circomlib/circuits/comparators.circom";

/// @title PoodfunShieldedClaim (v3.1.0 — Hardened Audit Release)
/// @notice Groth16 ZK-SNARK circuit for Poodfun v3 Shielded Pool & Private Trader Rewards.
///         - Depth-16 Poseidon Merkle Tree (65,536 shielded commitments)
///         - Enforces non-zero secret & nullifier (and non-zero distinct changeSecret/changeNullifier)
///         - Supports anti-fingerprint partial withdrawal with encrypted on-chain changeCommitment
///         - Binds recipient (< 2^160) & relayerAndFee (< 2^176) against MEV/relayer tampering
template PoodfunShieldedClaim(LEVELS) {
    // -------------------------------------------------------------------------
    // Public Inputs (7)
    // -------------------------------------------------------------------------
    signal input root;
    signal input nullifierHash;
    signal input domain;
    signal input withdrawAmount;
    signal input changeCommitment;
    signal input recipient;
    signal input relayerAndFee;

    // -------------------------------------------------------------------------
    // Private Inputs
    // -------------------------------------------------------------------------
    signal input secret;
    signal input nullifier;
    signal input noteAmount;
    signal input pathElements[LEVELS];
    signal input pathIndices[LEVELS];
    signal input changeSecret;
    signal input changeNullifier;

    // -------------------------------------------------------------------------
    // 0. Non-zero secret & nullifier guards (Audit L-01)
    // -------------------------------------------------------------------------
    component secretZero = IsZero();
    secretZero.in <== secret;
    secretZero.out === 0;

    component nullifierZero = IsZero();
    nullifierZero.in <== nullifier;
    nullifierZero.out === 0;

    // -------------------------------------------------------------------------
    // 1. Range-check amounts (< 2^120) & enforce value conservation
    //    noteAmount == withdrawAmount + changeAmount, withdrawAmount > 0
    // -------------------------------------------------------------------------
    signal changeAmount;
    changeAmount <== noteAmount - withdrawAmount;

    component noteBits = Num2Bits(120);
    noteBits.in <== noteAmount;

    component withdrawBits = Num2Bits(120);
    withdrawBits.in <== withdrawAmount;

    component changeBits = Num2Bits(120);
    changeBits.in <== changeAmount;

    component withdrawZero = IsZero();
    withdrawZero.in <== withdrawAmount;
    withdrawZero.out === 0;

    // -------------------------------------------------------------------------
    // 2. Reconstruct Input Leaf Commitment
    //    secretHash = Poseidon(secret, nullifier)
    //    innerLeaf  = Poseidon(secretHash, noteAmount)
    //    leaf       = Poseidon(innerLeaf, domain)
    // -------------------------------------------------------------------------
    component secretHasher = Poseidon(2);
    secretHasher.inputs[0] <== secret;
    secretHasher.inputs[1] <== nullifier;

    component innerHasher = Poseidon(2);
    innerHasher.inputs[0] <== secretHasher.out;
    innerHasher.inputs[1] <== noteAmount;

    component leafHasher = Poseidon(2);
    leafHasher.inputs[0] <== innerHasher.out;
    leafHasher.inputs[1] <== domain;

    // -------------------------------------------------------------------------
    // 3. Domain-Separated Nullifier Hash (reveals ZERO info about leafIndex)
    // -------------------------------------------------------------------------
    component nullifierHasher = Poseidon(2);
    nullifierHasher.inputs[0] <== nullifier;
    nullifierHasher.inputs[1] <== domain;
    nullifierHash === nullifierHasher.out;

    // -------------------------------------------------------------------------
    // 4. Poseidon(2) Merkle Membership Proof (depth = LEVELS)
    // -------------------------------------------------------------------------
    signal levelHashes[LEVELS + 1];
    levelHashes[0] <== leafHasher.out;

    component merkleHashers[LEVELS];
    signal leftSel[LEVELS];
    signal rightSel[LEVELS];

    for (var i = 0; i < LEVELS; i++) {
        pathIndices[i] * (pathIndices[i] - 1) === 0;

        leftSel[i] <== levelHashes[i] + pathIndices[i] * (pathElements[i] - levelHashes[i]);
        rightSel[i] <== pathElements[i] + pathIndices[i] * (levelHashes[i] - pathElements[i]);

        merkleHashers[i] = Poseidon(2);
        merkleHashers[i].inputs[0] <== leftSel[i];
        merkleHashers[i].inputs[1] <== rightSel[i];
        levelHashes[i + 1] <== merkleHashers[i].out;
    }

    root === levelHashes[LEVELS];

    // -------------------------------------------------------------------------
    // 5. Encrypted Change Note Commitment
    //    If changeAmount == 0: changeCommitment MUST equal 0
    //    If changeAmount >  0: changeSecret != 0, changeNullifier != 0,
    //                          changeNullifier != nullifier,
    //                          changeCommitment == Poseidon(Poseidon(changeSecretHash, changeAmount), domain)
    // -------------------------------------------------------------------------
    component changeZero = IsZero();
    changeZero.in <== changeAmount;

    component changeSecretZero = IsZero();
    changeSecretZero.in <== changeSecret;
    (1 - changeZero.out) * changeSecretZero.out === 0;

    component changeNullifierZero = IsZero();
    changeNullifierZero.in <== changeNullifier;
    (1 - changeZero.out) * changeNullifierZero.out === 0;

    component sameNullifier = IsEqual();
    sameNullifier.in[0] <== nullifier;
    sameNullifier.in[1] <== changeNullifier;
    (1 - changeZero.out) * sameNullifier.out === 0;

    component changeSecretHasher = Poseidon(2);
    changeSecretHasher.inputs[0] <== changeSecret;
    changeSecretHasher.inputs[1] <== changeNullifier;

    component changeInnerHasher = Poseidon(2);
    changeInnerHasher.inputs[0] <== changeSecretHasher.out;
    changeInnerHasher.inputs[1] <== changeAmount;

    component changeLeafHasher = Poseidon(2);
    changeLeafHasher.inputs[0] <== changeInnerHasher.out;
    changeLeafHasher.inputs[1] <== domain;

    changeCommitment === (1 - changeZero.out) * changeLeafHasher.out;

    // -------------------------------------------------------------------------
    // 6. Cryptographically bind & range-check recipient (< 2^160) & relayerAndFee (< 2^176)
    // -------------------------------------------------------------------------
    component recipientBits = Num2Bits(160);
    recipientBits.in <== recipient;

    component relayerBits = Num2Bits(176);
    relayerBits.in <== relayerAndFee;

    signal recipientSquare;
    recipientSquare <== recipient * recipient;

    signal relayerAndFeeSquare;
    relayerAndFeeSquare <== relayerAndFee * relayerAndFee;
}

component main { public [
    root,
    nullifierHash,
    domain,
    withdrawAmount,
    changeCommitment,
    recipient,
    relayerAndFee
] } = PoodfunShieldedClaim(16);
