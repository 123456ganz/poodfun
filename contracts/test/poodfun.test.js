const { expect } = require('chai');
const { ethers } = require('hardhat');
const path = require('path');
const crypto = require('crypto');
const snarkjs = require('snarkjs');
const { buildPoseidon } = require('circomlibjs');

const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const BN254_Q = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const ZERO_VALUE = BigInt(ethers.keccak256(ethers.toUtf8Bytes('poodfun.zk.shielded.v3.zero'))) % SNARK_FIELD;
const TREE_DEPTH = 16;
const WASM_PATH = path.resolve(__dirname, '../../web/public/zk/shielded_claim.wasm');
const ZKEY_PATH = path.resolve(__dirname, '../../web/public/zk/shielded_claim_final.zkey');

let poseidon;
let F;

function pHash(a, b) {
  return BigInt(F.toString(poseidon([BigInt(a), BigInt(b)])));
}

function randomField() {
  let v = 0n;
  while (v === 0n) {
    v = BigInt('0x' + crypto.randomBytes(31).toString('hex')) % SNARK_FIELD;
  }
  return v;
}

function computeDomain(chainId, zkPoolAddr, assetOrVault, kind) {
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'address', 'address', 'uint256'],
    [BigInt(chainId), zkPoolAddr, assetOrVault, BigInt(kind)]
  );
  return BigInt(ethers.keccak256(encoded)) % SNARK_FIELD;
}

function buildMerkleProof(leaves, leafIndex) {
  const zeros = [ZERO_VALUE];
  for (let i = 1; i <= TREE_DEPTH; i++) {
    zeros.push(pHash(zeros[i - 1], zeros[i - 1]));
  }
  let level = leaves.map((x) => BigInt(x));
  const pathElements = [];
  const pathIndices = [];
  let idx = leafIndex;

  for (let d = 0; d < TREE_DEPTH; d++) {
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    const sibling = siblingIdx < level.length ? level[siblingIdx] : zeros[d];
    pathElements.push(sibling.toString());
    pathIndices.push(isRight ? '1' : '0');

    const nextLevel = [];
    const len = Math.ceil(level.length / 2);
    for (let j = 0; j < len; j++) {
      const left = level[j * 2] ?? zeros[d];
      const right = level[j * 2 + 1] ?? zeros[d];
      nextLevel.push(pHash(left, right));
    }
    level = nextLevel;
    idx = Math.floor(idx / 2);
  }
  const root = level.length > 0 ? level[0] : zeros[TREE_DEPTH];
  return { root, pathElements, pathIndices };
}

async function generateShieldedClaimProof({
  leaves,
  leafIndex,
  secret,
  nullifier,
  noteAmount,
  domain,
  withdrawAmount,
  changeSecret,
  changeNullifier,
  recipient,
  relayer,
  relayerFeeBps,
}) {
  const { root, pathElements, pathIndices } = buildMerkleProof(leaves, leafIndex);
  const changeAmount = BigInt(noteAmount) - BigInt(withdrawAmount);
  const nullifierHash = pHash(nullifier, domain);

  let changeCommitment = 0n;
  if (changeAmount > 0n) {
    const changeSecretHash = pHash(changeSecret, changeNullifier);
    changeCommitment = pHash(pHash(changeSecretHash, changeAmount), domain);
  }

  const relayerAndFee = (BigInt(relayer) << 16n) | BigInt(relayerFeeBps);

  const input = {
    root: root.toString(),
    nullifierHash: nullifierHash.toString(),
    domain: domain.toString(),
    withdrawAmount: BigInt(withdrawAmount).toString(),
    changeCommitment: changeCommitment.toString(),
    recipient: BigInt(recipient).toString(),
    relayerAndFee: relayerAndFee.toString(),
    secret: BigInt(secret).toString(),
    nullifier: BigInt(nullifier).toString(),
    noteAmount: BigInt(noteAmount).toString(),
    pathElements,
    pathIndices,
    changeSecret: BigInt(changeSecret).toString(),
    changeNullifier: BigInt(changeNullifier).toString(),
  };

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, WASM_PATH, ZKEY_PATH);
  const calldata = await snarkjs.groth16.exportSolidityCallData(proof, publicSignals);
  const parsed = JSON.parse('[' + calldata + ']');
  return {
    pA: parsed[0],
    pB: parsed[1],
    pC: parsed[2],
    pubSignals: parsed[3],
    root,
    nullifierHash,
    changeCommitment,
    changeAmount,
  };
}

function makeCreatorCommitment(walletAddr, salt) {
  return ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['address', 'bytes32'], [walletAddr, salt]));
}

async function signCreatorClaim({ vaultAddress, chainId, signerWallet, noteId, nonce, recipient, maxRelayerFeeBps, deadline }) {
  return signerWallet.signTypedData(
    { name: 'PoodfunGhostVault', version: '3', chainId, verifyingContract: vaultAddress },
    {
      PoodfunClaim: [
        { name: 'noteId', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'recipient', type: 'address' },
        { name: 'maxRelayerFeeBps', type: 'uint16' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    { noteId, nonce, recipient, maxRelayerFeeBps, deadline }
  );
}

async function signCreatorSplit({ vaultAddress, chainId, signerWallet, noteId, nonce, splitBpsA, newCommitmentA, newCommitmentB, deadline }) {
  return signerWallet.signTypedData(
    { name: 'PoodfunGhostVault', version: '3', chainId, verifyingContract: vaultAddress },
    {
      PoodfunSplit: [
        { name: 'noteId', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'splitBpsA', type: 'uint16' },
        { name: 'newCommitmentA', type: 'bytes32' },
        { name: 'newCommitmentB', type: 'bytes32' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    { noteId, nonce, splitBpsA, newCommitmentA, newCommitmentB, deadline }
  );
}

async function signLauncherRefund({ launcherAddress, chainId, signerWallet, noteId, recipient, deadline }) {
  return signerWallet.signTypedData(
    { name: 'PoodfunGhostLauncher', version: '3', chainId, verifyingContract: launcherAddress },
    {
      PoodfunRefund: [
        { name: 'noteId', type: 'uint256' },
        { name: 'recipient', type: 'address' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    { noteId, recipient, deadline }
  );
}

async function advanceTime(seconds) {
  await ethers.provider.send('evm_increaseTime', [seconds]);
  await ethers.provider.send('evm_mine', []);
}

describe('Poodfun v3.1.0 — Audit-Hardened Groth16 ZK-SNARK Shielded Pool + Flap Pool Launch', function () {
  this.timeout(120000);

  let deployer, creator, alice, bob, charlie, sniper, relayer, treasury, freshB1, freshB2;
  let poseidonContract, verifierContract, zkPool, dock, portal, launcherFactory, vaultFactory, tUsdt;
  let chainId;

  before(async function () {
    poseidon = await buildPoseidon();
    F = poseidon.F;
  });

  beforeEach(async function () {
    [deployer, creator, alice, bob, charlie, sniper, relayer, treasury, freshB1, freshB2] =
      await ethers.getSigners();
    chainId = Number((await ethers.provider.getNetwork()).chainId);

    const PoseidonT3 = await ethers.getContractFactory('PoodfunPoseidonT3');
    poseidonContract = await PoseidonT3.deploy();
    await poseidonContract.waitForDeployment();

    const Verifier = await ethers.getContractFactory('Groth16ShieldedClaimVerifier');
    verifierContract = await Verifier.deploy();
    await verifierContract.waitForDeployment();

    const ZkPool = await ethers.getContractFactory('PoodfunZkShieldedPool');
    zkPool = await ZkPool.deploy(await poseidonContract.getAddress(), await verifierContract.getAddress());
    await zkPool.waitForDeployment();

    const Dock = await ethers.getContractFactory('PoodfunTestnetTokenDock');
    dock = await Dock.deploy();
    await dock.waitForDeployment();

    const Portal = await ethers.getContractFactory('PoodfunTestnetPortal');
    portal = await Portal.deploy(await dock.getAddress(), await zkPool.getAddress());
    await portal.waitForDeployment();

    const nonce = await ethers.provider.getTransactionCount(deployer.address);
    const predictedVaultFactory = ethers.getCreateAddress({ from: deployer.address, nonce: nonce + 1 });

    const LauncherFactory = await ethers.getContractFactory('PoodfunGhostLauncherFactory');
    launcherFactory = await LauncherFactory.deploy(
      await portal.getAddress(),
      deployer.address,
      predictedVaultFactory
    );
    await launcherFactory.waitForDeployment();

    const VaultFactory = await ethers.getContractFactory('PoodfunGhostVaultFactory');
    vaultFactory = await VaultFactory.deploy(
      await launcherFactory.getAddress(),
      await portal.getAddress(),
      deployer.address,
      await dock.getAddress(),
      await zkPool.getAddress()
    );
    await vaultFactory.waitForDeployment();
    expect(await vaultFactory.getAddress()).to.equal(predictedVaultFactory);

    await portal.setLauncherFactoryEnabled(await launcherFactory.getAddress(), true);
    // Audit H-01: Authorize vaultFactory on zkPool so launched tokens & vaults are auto-registered!
    await zkPool.setFactoryAuthorized(await vaultFactory.getAddress(), true);

    const QuoteFaucet = await ethers.getContractFactory('PoodfunTestnetQuoteToken');
    tUsdt = await QuoteFaucet.deploy(
      'Test USDT',
      'tUSDT',
      ethers.parseEther('100000'),
      ethers.parseEther('1'),
      'STABLECOIN'
    );
    await tUsdt.waitForDeployment();

    for (const u of [creator, alice, bob, charlie, sniper]) {
      await tUsdt.connect(u).claimFaucet();
    }
  });

  async function launchDemoCoin({ quoteTokenAddr, targetRaise, vestingDuration = 30 * 86400, epochDuration = 300, symbol = 'ZKP' }) {
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const creatorKey = ethers.Wallet.createRandom();
    const creatorSalt = ethers.hexlify(ethers.randomBytes(32));
    const commitment = makeCreatorCommitment(creatorKey.address, creatorSalt);

    const cfg = {
      name: 'ZK Pood Coin',
      symbol,
      meta: JSON.stringify({ desc: 'v3.1 Audit Hardened', img: 'data:image/png;base64,' + 'A'.repeat(2000) }),
      salt,
      quoteToken: quoteTokenAddr,
      targetRaise,
      saleDuration: 3600,
      vestingDuration,
      epochDuration,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };

    const data = ethers.AbiCoder.defaultAbiCoder().encode(
      [
        'tuple(string name,string symbol,string meta,bytes32 salt,address quoteToken,uint256 targetRaise,uint256 saleDuration,uint256 vestingDuration,uint256 epochDuration,address vaultFactory,address platformTreasury)',
      ],
      [cfg]
    );

    const saltFee = await portal.SALT_LOCK_FEE();
    let value = saltFee;
    if (quoteTokenAddr === ethers.ZeroAddress) {
      value = saltFee + targetRaise;
    } else {
      await tUsdt.connect(creator).approve(await portal.getAddress(), targetRaise);
    }

    await portal
      .connect(creator)
      .instantLaunchCoin(await launcherFactory.getAddress(), data, [commitment], [targetRaise], { value });

    const allLaunchers = await portal.getAllLaunchers();
    const launcherAddr = allLaunchers[allLaunchers.length - 1];
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', launcherAddr);
    const tokenAddr = await launcher.token();
    const poolAddr = await launcher.pool();
    const vaultAddr = await launcher.vault();

    return {
      launcher,
      token: await ethers.getContractAt('PoodfunLaunchedToken', tokenAddr),
      pool: await ethers.getContractAt('PoodfunV2AmmPool', poolAddr),
      vault: await ethers.getContractAt('PoodfunGhostVault', vaultAddr),
      creatorKey,
      creatorSalt,
    };
  }

  it('1. PoodfunPoseidonT3 matches circomlibjs bit-for-bit AND rejects inputs >= SNARK_FIELD (Audit L-02)', async function () {
    const vectors = [
      [0n, 0n],
      [1n, 2n],
      [ZERO_VALUE, ZERO_VALUE],
      [SNARK_FIELD - 1n, SNARK_FIELD - 2n],
      [randomField(), randomField()],
    ];
    for (const [a, b] of vectors) {
      expect(await poseidonContract.hash(a, b)).to.equal(pHash(a, b));
    }
    // Audit L-02: Inputs >= SNARK_FIELD MUST revert instead of silently reducing mod F!
    await expect(poseidonContract.hash(SNARK_FIELD, 1n)).to.be.reverted;
    await expect(poseidonContract.hash(1n, SNARK_FIELD + 5n)).to.be.reverted;
  });

  it('2. Flap v3.1.0 Spec, Anti-Spam Registry (Audit H-01), Zero-Tax Dust Rejection (Audit C-02/M-08) & Exact 2.0% Split', async function () {
    const { launcher, token, pool, vault } = await launchDemoCoin({
      quoteTokenAddr: await tUsdt.getAddress(),
      targetRaise: ethers.parseEther('2000'),
    });

    expect(await vault.version()).to.equal('v3.1.0');
    expect(await launcher.version()).to.equal('v3.1.0');
    expect(await zkPool.version()).to.equal('v3.1.0');
    expect(await zkPool.TREE_DEPTH()).to.equal(16n);
    expect(await zkPool.ZERO_VALUE()).to.equal(ZERO_VALUE);

    // Audit M-01: vaultUISchema() has exact 10 inputs for claimZkReward & empty write outputs
    const schema = await vault.vaultUISchema();
    expect(schema.methods[1].name).to.equal('claimZkReward');
    expect(schema.methods[1].inputs.length).to.equal(10);
    expect(schema.methods[1].outputs.length).to.equal(0);

    // Audit H-01: Unauthorized EOA spamming mintRewardNote(1, 1) or fake token shieldTokens MUST revert Unauthorized!
    await expect(zkPool.connect(sniper).mintRewardNote(1n, 1n)).to.be.revertedWithCustomError(zkPool, 'Unauthorized');
    await expect(
      zkPool.connect(sniper).shieldTokens(await tUsdt.getAddress(), 1n, ethers.parseEther('1'))
    ).to.be.revertedWithCustomError(zkPool, 'Unauthorized');

    // Audit C-02 / M-08: Zero-tax dust swap (49 wei) MUST revert!
    await tUsdt.connect(sniper).approve(await pool.getAddress(), 1000n);
    await expect(pool.connect(sniper).swapBuy(49n, 0)).to.be.revertedWithCustomError(pool, 'ZeroAmount');
    await expect(
      pool.connect(sniper).buyShieldedZk(49n, 0, pHash(randomField(), randomField()), pHash(randomField(), randomField()))
    ).to.be.revertedWithCustomError(pool, 'ZeroAmount');

    // Standard buy 1000 tUSDT -> 2% tax = 20 tUSDT (85% = 17 Vault, 10% = 2 Burn, 5% = 1 Flap)
    const buyAmt = ethers.parseEther('1000');
    await tUsdt.connect(alice).approve(await pool.getAddress(), buyAmt);
    await pool.connect(alice).swapBuy(buyAmt, 0);

    expect(await tUsdt.balanceOf('0x000000000000000000000000000000000000dEaD')).to.equal(ethers.parseEther('2'));
    expect(await vault.totalRevenue()).to.equal(ethers.parseEther('17'));
    expect(await vault.creatorRevenueAccrued()).to.equal(ethers.parseEther('8.5'));
    expect(await vault.traderRevenueAccrued()).to.equal(ethers.parseEther('6.8'));
    expect(await vault.platformRevenueAccrued()).to.equal(ethers.parseEther('1.7'));
  });

  it('3. Depth-16 ZK Buy (Quantized Whole Tokens H-03) -> Bound Relayer Partial Claim, Open-Relayer Fee Block (H-02), Duplicate SecretHash Block (M-04) & pAy >= q Block (L-03)', async function () {
    const { token, pool } = await launchDemoCoin({
      quoteTokenAddr: await tUsdt.getAddress(),
      targetRaise: ethers.parseEther('2000'),
    });
    const poolAddr = await pool.getAddress();
    const tokenAddr = await token.getAddress();
    const zkPoolAddr = await zkPool.getAddress();

    const buyTier = ethers.parseEther('100');
    const aliceSecret = randomField();
    const aliceNullifier = randomField();
    const aliceTokenSH = pHash(aliceSecret, aliceNullifier);

    await tUsdt.connect(alice).approve(poolAddr, buyTier * 2n);
    const txA = await pool
      .connect(alice)
      .buyShieldedZk(buyTier, 0, aliceTokenSH, pHash(randomField(), randomField()));
    const rcA = await txA.wait();
    const zkBuyLogA = rcA.logs
      .map((l) => {
        try { return pool.interface.parseLog(l); } catch { return null; }
      })
      .find((e) => e && e.name === 'ZkShieldedBuy');

    const aliceTokensOut = zkBuyLogA.args.tokensShielded;
    const aliceTokenLeafIdx = Number(zkBuyLogA.args.tokenLeafIndex);

    // Audit H-03: Shielded tokens MUST be quantized cleanly to whole-token 1e18 multiples (zero wei-dust fingerprint!)
    expect(aliceTokensOut % ethers.parseEther('1')).to.equal(0n);
    expect(await token.balanceOf(alice.address)).to.equal(0n);

    // Audit M-04: Reusing the SAME secretHash for a second deposit MUST revert SecretHashAlreadyUsed!
    await expect(
      pool.connect(alice).buyShieldedZk(buyTier, 0, aliceTokenSH, pHash(randomField(), randomField()))
    ).to.be.revertedWithCustomError(zkPool, 'SecretHashAlreadyUsed');

    // Bob & Charlie buy via ZK Private Pool to grow anonymity set
    await tUsdt.connect(bob).approve(poolAddr, buyTier);
    await pool.connect(bob).buyShieldedZk(buyTier, 0, pHash(randomField(), randomField()), pHash(randomField(), randomField()));
    await tUsdt.connect(charlie).approve(poolAddr, buyTier);
    await pool.connect(charlie).buyShieldedZk(buyTier, 0, pHash(randomField(), randomField()), pHash(randomField(), randomField()));

    const allLeaves = await zkPool.getLeaves(0, 100);
    const tokenDomain = computeDomain(chainId, zkPoolAddr, tokenAddr, 1);
    const withdrawChunk1 = ethers.parseEther('20000000');

    // Audit H-02: Open-relayer (`relayer == 0`) with non-zero fee MUST revert InvalidRelayerConfig!
    const badRelayerProof = await generateShieldedClaimProof({
      leaves: allLeaves,
      leafIndex: aliceTokenLeafIdx,
      secret: aliceSecret,
      nullifier: aliceNullifier,
      noteAmount: aliceTokensOut,
      domain: tokenDomain,
      withdrawAmount: withdrawChunk1,
      changeSecret: randomField(),
      changeNullifier: randomField(),
      recipient: freshB1.address,
      relayer: ethers.ZeroAddress,
      relayerFeeBps: 50,
    });
    await expect(
      zkPool
        .connect(relayer)
        .claimShieldedTokens(
          badRelayerProof.pA, badRelayerProof.pB, badRelayerProof.pC,
          badRelayerProof.root, badRelayerProof.nullifierHash, tokenAddr,
          withdrawChunk1, badRelayerProof.changeCommitment, freshB1.address,
          ethers.ZeroAddress, 50
        )
    ).to.be.revertedWithCustomError(zkPool, 'InvalidRelayerConfig');

    // Legitimate BOUND Relayer (`relayer = relayer.address`, 50 bps) Anti-Fingerprint Partial Claim #1!
    const changeSecret = randomField();
    const changeNullifier = randomField();
    const proof1 = await generateShieldedClaimProof({
      leaves: allLeaves,
      leafIndex: aliceTokenLeafIdx,
      secret: aliceSecret,
      nullifier: aliceNullifier,
      noteAmount: aliceTokensOut,
      domain: tokenDomain,
      withdrawAmount: withdrawChunk1,
      changeSecret,
      changeNullifier,
      recipient: freshB1.address,
      relayer: relayer.address,
      relayerFeeBps: 50,
    });

    // Audit H-02: Unauthorized MEV front-runner trying to steal relayer fee MUST revert UnauthorizedRelayer!
    await expect(
      zkPool
        .connect(sniper)
        .claimShieldedTokens(
          proof1.pA, proof1.pB, proof1.pC, proof1.root, proof1.nullifierHash,
          tokenAddr, withdrawChunk1, proof1.changeCommitment, freshB1.address,
          relayer.address, 50
        )
    ).to.be.revertedWithCustomError(zkPool, 'UnauthorizedRelayer');

    // Audit L-03: Non-canonical pA[1] >= q malleability MUST be rejected by Groth16ShieldedClaimVerifier!
    const nonCanonicalY = BN254_Q + (((1n << 256n) % BN254_Q) + BigInt(proof1.pA[1])) % BN254_Q;
    await expect(
      zkPool
        .connect(relayer)
        .claimShieldedTokens(
          [proof1.pA[0], nonCanonicalY.toString()], proof1.pB, proof1.pC,
          proof1.root, proof1.nullifierHash, tokenAddr, withdrawChunk1,
          proof1.changeCommitment, freshB1.address, relayer.address, 50
        )
    ).to.be.revertedWithCustomError(zkPool, 'InvalidZkProof');

    // Bound relayer executes successfully!
    const claimTx1 = await zkPool
      .connect(relayer)
      .claimShieldedTokens(
        proof1.pA, proof1.pB, proof1.pC, proof1.root, proof1.nullifierHash,
        tokenAddr, withdrawChunk1, proof1.changeCommitment, freshB1.address,
        relayer.address, 50
      );
    const claimRc1 = await claimTx1.wait();
    const claimEvent1 = claimRc1.logs
      .map((l) => {
        try { return zkPool.interface.parseLog(l); } catch { return null; }
      })
      .find((e) => e && e.name === 'ShieldedTokensClaimed');

    const expectedRelFee = (withdrawChunk1 * 50n) / 10000n;
    expect(await token.balanceOf(freshB1.address)).to.equal(withdrawChunk1 - expectedRelFee);
    expect(await token.balanceOf(relayer.address)).to.equal(expectedRelFee);

    // Double-spend MUST fail NullifierAlreadySpent!
    await expect(
      zkPool
        .connect(relayer)
        .claimShieldedTokens(
          proof1.pA, proof1.pB, proof1.pC, proof1.root, proof1.nullifierHash,
          tokenAddr, withdrawChunk1, proof1.changeCommitment, freshB1.address,
          relayer.address, 50
        )
    ).to.be.revertedWithCustomError(zkPool, 'NullifierAlreadySpent');

    // Self-claim Change Note #2 directly from freshB2 with `relayer = address(0)` & `relayerFeeBps = 0`!
    const updatedLeaves = await zkPool.getLeaves(0, 100);
    const remainingAmt = aliceTokensOut - withdrawChunk1;
    const proof2 = await generateShieldedClaimProof({
      leaves: updatedLeaves,
      leafIndex: Number(claimEvent1.args.changeLeafIndex),
      secret: changeSecret,
      nullifier: changeNullifier,
      noteAmount: remainingAmt,
      domain: tokenDomain,
      withdrawAmount: remainingAmt,
      changeSecret: 0n,
      changeNullifier: 0n,
      recipient: freshB2.address,
      relayer: ethers.ZeroAddress,
      relayerFeeBps: 0,
    });
    await zkPool
      .connect(freshB2)
      .claimShieldedTokens(
        proof2.pA, proof2.pB, proof2.pC, proof2.root, proof2.nullifierHash,
        tokenAddr, remainingAmt, 0n, freshB2.address, ethers.ZeroAddress, 0
      );
    expect(await token.balanceOf(freshB2.address)).to.equal(remainingAmt);
    expect(await token.balanceOf(alice.address)).to.equal(0n);
  });

  it('4. Pure Single-Asset ERC-4626 ZK Quote Rewards (C-01..C-04) + Zero Freeze First Direct Buy (H-01) + Anchored Vesting (H-06)', async function () {
    const { token, pool, vault } = await launchDemoCoin({
      quoteTokenAddr: await tUsdt.getAddress(),
      targetRaise: ethers.parseEther('2000'),
    });
    const poolAddr = await pool.getAddress();
    const vaultAddr = await vault.getAddress();
    const zkPoolAddr = await zkPool.getAddress();

    // Advance 10 days BEFORE any direct buy -> Audit H-06: 0 back-dated tokens should vest before first direct buy!
    await advanceTime(10 * 86400);

    // 1. Alice buys 100 tUSDT via ZK Private Pool
    const aliceRewSecret = randomField();
    const aliceRewNullifier = randomField();
    await tUsdt.connect(alice).approve(poolAddr, ethers.parseEther('100'));
    const txA = await pool
      .connect(alice)
      .buyShieldedZk(
        ethers.parseEther('100'),
        0,
        pHash(randomField(), randomField()),
        pHash(aliceRewSecret, aliceRewNullifier)
      );
    const rcA = await txA.wait();
    const evA = rcA.logs
      .map((l) => {
        try { return pool.interface.parseLog(l); } catch { return null; }
      })
      .find((e) => e && e.name === 'ZkShieldedBuy');
    const aliceRewLeafIdx = Number(evA.args.rewardLeafIndex);
    const aliceRewShares = evA.args.rewardShares;

    // 2. Direct trader Bob makes FIRST Direct Buy after 10 days -> Audit H-06: rawPendingTokens MUST be 0 immediately!
    await tUsdt.connect(bob).approve(poolAddr, ethers.parseEther('2000'));
    await pool.connect(bob).swapBuy(ethers.parseEther('2000'), 0);
    const [, bobTokensAtT0] = await vault.previewDirectTraderReward(bob.address);
    expect(bobTokensAtT0).to.equal(0n);

    // Bob sells back -> generates real quote fees for both Direct & ZK pools
    const bobTokens = await token.balanceOf(bob.address);
    await token.connect(bob).approve(poolAddr, bobTokens);
    await pool.connect(bob).swapSell(bobTokens, 0);

    const [aliceQuoteBeforeSniper] = await vault.previewZkRewardForShares(aliceRewShares);
    expect(aliceQuoteBeforeSniper).to.be.gt(ethers.parseEther('1'));

    // 3. EVIL SNIPER ATTACK (5,000 tUSDT ZK buy + immediate 100% ZK reward claim):
    const sniperRewSecret = randomField();
    const sniperRewNullifier = randomField();
    await tUsdt.connect(sniper).approve(poolAddr, ethers.parseEther('5000'));
    const txS = await pool
      .connect(sniper)
      .buyShieldedZk(
        ethers.parseEther('5000'),
        0,
        pHash(randomField(), randomField()),
        pHash(sniperRewSecret, sniperRewNullifier)
      );
    const rcS = await txS.wait();
    const evS = rcS.logs
      .map((l) => {
        try { return pool.interface.parseLog(l); } catch { return null; }
      })
      .find((e) => e && e.name === 'ZkShieldedBuy');
    const sniperRewShares = evS.args.rewardShares;

    const zkVolBeforeSniperClaim = await vault.totalZkVolume();
    const leavesAfterSniper = await zkPool.getLeaves(0, 100);
    const rewardDomain = computeDomain(chainId, zkPoolAddr, vaultAddr, 2);
    const sniperProof = await generateShieldedClaimProof({
      leaves: leavesAfterSniper,
      leafIndex: Number(evS.args.rewardLeafIndex),
      secret: sniperRewSecret,
      nullifier: sniperRewNullifier,
      noteAmount: sniperRewShares,
      domain: rewardDomain,
      withdrawAmount: sniperRewShares,
      changeSecret: 0n,
      changeNullifier: 0n,
      recipient: sniper.address,
      relayer: ethers.ZeroAddress,
      relayerFeeBps: 0,
    });

    const sniperUsdtBefore = await tUsdt.balanceOf(sniper.address);
    await vault
      .connect(sniper)
      .claimZkReward(
        sniperProof.pA, sniperProof.pB, sniperProof.pC, sniperProof.root,
        sniperProof.nullifierHash, sniperRewShares, 0n, sniper.address, ethers.ZeroAddress, 0
      );
    const sniperPayout = (await tUsdt.balanceOf(sniper.address)) - sniperUsdtBefore;

    // Sniper gets strictly <= his own buy's trader slice (zero stolen from Alice & zero tokens stolen C-01!)
    expect(sniperPayout).to.be.lte(ethers.parseEther('34'));
    expect(await token.balanceOf(sniper.address)).to.equal(0n);

    // Audit C-04: totalZkVolume MUST have decreased proportionally after sniper claimed!
    expect(await vault.totalZkVolume()).to.be.lt(zkVolBeforeSniperClaim);

    // Alice's accumulated quote reward MUST BE >= her balance before sniper arrived (ZERO dilution!)
    const [aliceQuoteAfterSniper] = await vault.previewZkRewardForShares(aliceRewShares);
    expect(aliceQuoteAfterSniper).to.be.gte(aliceQuoteBeforeSniper);

    // 4. Alice claims 50% of her ZK Quote Reward via Bound Relayer to freshB1, then remaining 50% to freshB2!
    const halfShares = aliceRewShares / 2n;
    const aliceChSec = randomField();
    const aliceChNul = randomField();
    const leavesNow = await zkPool.getLeaves(0, 100);
    const aliceRewProof1 = await generateShieldedClaimProof({
      leaves: leavesNow,
      leafIndex: aliceRewLeafIdx,
      secret: aliceRewSecret,
      nullifier: aliceRewNullifier,
      noteAmount: aliceRewShares,
      domain: rewardDomain,
      withdrawAmount: halfShares,
      changeSecret: aliceChSec,
      changeNullifier: aliceChNul,
      recipient: freshB1.address,
      relayer: relayer.address,
      relayerFeeBps: 100,
    });
    const rewTx1 = await vault
      .connect(relayer)
      .claimZkReward(
        aliceRewProof1.pA, aliceRewProof1.pB, aliceRewProof1.pC, aliceRewProof1.root,
        aliceRewProof1.nullifierHash, halfShares, aliceRewProof1.changeCommitment,
        freshB1.address, relayer.address, 100
      );
    const rewRc1 = await rewTx1.wait();
    const rewEv1 = rewRc1.logs
      .map((l) => {
        try { return vault.interface.parseLog(l); } catch { return null; }
      })
      .find((e) => e && e.name === 'ZkRewardClaimed');

    expect(await tUsdt.balanceOf(freshB1.address)).to.be.gt(0n);
    expect(await tUsdt.balanceOf(relayer.address)).to.be.gt(0n);

    // Claim remaining 50% to freshB2 -> totalZkRewardShares AND totalZkVolume BOTH hit exact 0 (Audit C-04)!
    const remShares = aliceRewShares - halfShares;
    const leaves2 = await zkPool.getLeaves(0, 100);
    const aliceRewProof2 = await generateShieldedClaimProof({
      leaves: leaves2,
      leafIndex: Number(rewEv1.args.changeLeafIndex),
      secret: aliceChSec,
      nullifier: aliceChNul,
      noteAmount: remShares,
      domain: rewardDomain,
      withdrawAmount: remShares,
      changeSecret: 0n,
      changeNullifier: 0n,
      recipient: freshB2.address,
      relayer: ethers.ZeroAddress,
      relayerFeeBps: 0,
    });
    await vault
      .connect(freshB2)
      .claimZkReward(
        aliceRewProof2.pA, aliceRewProof2.pB, aliceRewProof2.pC, aliceRewProof2.root,
        aliceRewProof2.nullifierHash, remShares, 0n, freshB2.address, ethers.ZeroAddress, 0
      );
    expect(await vault.totalZkRewardShares()).to.equal(0n);
    expect(await vault.totalZkVolume()).to.equal(0n);

    // 5. Advance 1 day -> Bob claims Direct Quote + Guarded 150M Loyalty Tokens in 1 click!
    await advanceTime(86400);
    const bobUsdtBefore = await tUsdt.balanceOf(bob.address);
    await vault.connect(bob).claimDirectReward(bob.address);
    expect(await tUsdt.balanceOf(bob.address)).to.be.gt(bobUsdtBefore);
    expect(await token.balanceOf(bob.address)).to.be.gt(0n);
  });

  it('5. Symmetric Anti-Dump Guard (Audit H-03 & M-02), Creator splitNote() & Guardian Platform Fallback (Audit M-06)', async function () {
    const { token, pool, vault, creatorKey, creatorSalt } = await launchDemoCoin({
      quoteTokenAddr: await tUsdt.getAddress(),
      targetRaise: ethers.parseEther('2000'),
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
    });
    const poolAddr = await pool.getAddress();
    const vaultAddr = await vault.getAddress();

    // Sudden single-block reserve crush (pump 95k tUSDT -> reserve drops ~98%!)
    await tUsdt.connect(alice).approve(poolAddr, ethers.parseEther('95000'));
    await pool.connect(alice).swapBuy(ethers.parseEther('95000'), 0);

    await advanceTime(31 * 86400);

    // Audit H-03: Symmetric -25%/day downward clamp prevents crushing effectiveReserve to near 0 in 1 epoch!
    const [effRes, epochCap] = await vault.previewEpochLiquidityGuard();
    expect(effRes).to.equal(ethers.parseEther('600000000')); // 800M * 0.75 = 600M (downward clamped -25%!)
    expect(epochCap).to.equal((effRes * 200n) / 10000n); // Exact <= 2.00%

    const latestTs = (await ethers.provider.getBlock('latest')).timestamp;
    const sig = await signCreatorClaim({
      vaultAddress: vaultAddr,
      chainId,
      signerWallet: creatorKey,
      noteId: 0n,
      nonce: 0n,
      recipient: freshB1.address,
      maxRelayerFeeBps: 50,
      deadline: latestTs + 3600,
    });
    await vault.connect(relayer).claimNoteGradual(0n, creatorSalt, freshB1.address, 50, latestTs + 3600, sig);

    const creatorTok = (await token.balanceOf(freshB1.address)) + (await token.balanceOf(relayer.address));
    expect(creatorTok).to.be.lte(epochCap);
    expect(await tUsdt.balanceOf(freshB1.address)).to.be.gt(ethers.parseEther('750'));

    // Creator splitNote()
    const childKeyA = ethers.Wallet.createRandom();
    const childKeyB = ethers.Wallet.createRandom();
    const childSaltA = ethers.hexlify(ethers.randomBytes(32));
    const childSaltB = ethers.hexlify(ethers.randomBytes(32));
    const splitSig = await signCreatorSplit({
      vaultAddress: vaultAddr,
      chainId,
      signerWallet: creatorKey,
      noteId: 0n,
      nonce: 1n,
      splitBpsA: 5000,
      newCommitmentA: makeCreatorCommitment(childKeyA.address, childSaltA),
      newCommitmentB: makeCreatorCommitment(childKeyB.address, childSaltB),
      deadline: latestTs + 3600,
    });
    await vault
      .connect(relayer)
      .splitNote(
        0n, creatorSalt, 5000,
        makeCreatorCommitment(childKeyA.address, childSaltA),
        makeCreatorCommitment(childKeyB.address, childSaltB),
        latestTs + 3600, splitSig
      );
    expect((await vault.getNoteState(0n)).retired).to.equal(true);

    // Audit M-06: Guardian (deployer) can push Platform Treasury claim safely to treasury!
    const treasBefore = await tUsdt.balanceOf(treasury.address);
    await vault.connect(deployer).claimPlatform();
    expect(await tUsdt.balanceOf(treasury.address)).to.be.gt(treasBefore);
  });

  it('6. Native tBNB Pair Full Depth-16 ZK Buy + ZK Token Claim + Native tBNB ZK Quote Reward Claim', async function () {
    const { token, pool, vault } = await launchDemoCoin({
      quoteTokenAddr: ethers.ZeroAddress,
      targetRaise: ethers.parseEther('1'),
      symbol: 'ZKBNB',
    });
    const tokenAddr = await token.getAddress();
    const vaultAddr = await vault.getAddress();
    const zkPoolAddr = await zkPool.getAddress();

    const tSec = randomField();
    const tNul = randomField();
    const rSec = randomField();
    const rNul = randomField();

    const tx = await pool
      .connect(alice)
      .buyShieldedZk(ethers.parseEther('0.5'), 0, pHash(tSec, tNul), pHash(rSec, rNul), {
        value: ethers.parseEther('0.5'),
      });
    const rc = await tx.wait();
    const ev = rc.logs
      .map((l) => {
        try { return pool.interface.parseLog(l); } catch { return null; }
      })
      .find((e) => e && e.name === 'ZkShieldedBuy');

    const leaves = await zkPool.getLeaves(0, 100);

    // Claim Shielded Tokens (relayer = 0, fee = 0)
    const tokProof = await generateShieldedClaimProof({
      leaves,
      leafIndex: Number(ev.args.tokenLeafIndex),
      secret: tSec,
      nullifier: tNul,
      noteAmount: ev.args.tokensShielded,
      domain: computeDomain(chainId, zkPoolAddr, tokenAddr, 1),
      withdrawAmount: ev.args.tokensShielded,
      changeSecret: 0n,
      changeNullifier: 0n,
      recipient: freshB1.address,
      relayer: ethers.ZeroAddress,
      relayerFeeBps: 0,
    });
    await zkPool
      .connect(freshB1)
      .claimShieldedTokens(
        tokProof.pA, tokProof.pB, tokProof.pC, tokProof.root, tokProof.nullifierHash,
        tokenAddr, ev.args.tokensShielded, 0n, freshB1.address, ethers.ZeroAddress, 0
      );
    expect(await token.balanceOf(freshB1.address)).to.equal(ev.args.tokensShielded);

    // Claim Native tBNB ZK Quote Reward via Bound Relayer to freshB2!
    const rewProof = await generateShieldedClaimProof({
      leaves,
      leafIndex: Number(ev.args.rewardLeafIndex),
      secret: rSec,
      nullifier: rNul,
      noteAmount: ev.args.rewardShares,
      domain: computeDomain(chainId, zkPoolAddr, vaultAddr, 2),
      withdrawAmount: ev.args.rewardShares,
      changeSecret: 0n,
      changeNullifier: 0n,
      recipient: freshB2.address,
      relayer: relayer.address,
      relayerFeeBps: 50,
    });
    const freshB2Before = await ethers.provider.getBalance(freshB2.address);
    await vault
      .connect(relayer)
      .claimZkReward(
        rewProof.pA, rewProof.pB, rewProof.pC, rewProof.root, rewProof.nullifierHash,
        ev.args.rewardShares, 0n, freshB2.address, relayer.address, 50
      );
    expect(await ethers.provider.getBalance(freshB2.address)).to.be.gt(freshB2Before);
  });

  it('7. Cross-Token Domain Replay Rejected + 2-Tx Launch Front-Run Blocked (H-05) + EIP-712 refundExpired (C-05)', async function () {
    const coin1 = await launchDemoCoin({ quoteTokenAddr: await tUsdt.getAddress(), targetRaise: ethers.parseEther('1000'), symbol: 'AAA' });
    const coin2 = await launchDemoCoin({ quoteTokenAddr: await tUsdt.getAddress(), targetRaise: ethers.parseEther('1000'), symbol: 'BBB' });
    const zkPoolAddr = await zkPool.getAddress();

    // Alice buys AAA via Standard swap, then shields 1,000,000 AAA directly into zkPool
    await tUsdt.connect(alice).approve(await coin1.pool.getAddress(), ethers.parseEther('100'));
    await coin1.pool.connect(alice).swapBuy(ethers.parseEther('100'), 0);

    const sec = randomField();
    const nul = randomField();
    const shieldAmt = ethers.parseEther('1000000');
    await coin1.token.connect(alice).approve(zkPoolAddr, shieldAmt);
    const tx = await zkPool.connect(alice).shieldTokens(await coin1.token.getAddress(), pHash(sec, nul), shieldAmt);
    const rc = await tx.wait();
    const ev = rc.logs
      .map((l) => {
        try { return zkPool.interface.parseLog(l); } catch { return null; }
      })
      .find((e) => e && e.name === 'TokensShielded');

    await tUsdt.connect(bob).approve(await coin2.pool.getAddress(), ethers.parseEther('100'));
    await coin2.pool.connect(bob).buyShieldedZk(ethers.parseEther('100'), 0, pHash(randomField(), randomField()), pHash(randomField(), randomField()));

    const leaves = await zkPool.getLeaves(0, 100);
    const proof = await generateShieldedClaimProof({
      leaves,
      leafIndex: Number(ev.args.leafIndex),
      secret: sec,
      nullifier: nul,
      noteAmount: shieldAmt,
      domain: computeDomain(chainId, zkPoolAddr, await coin1.token.getAddress(), 1),
      withdrawAmount: shieldAmt,
      changeSecret: 0n,
      changeNullifier: 0n,
      recipient: freshB1.address,
      relayer: ethers.ZeroAddress,
      relayerFeeBps: 0,
    });

    // Cross-token replay MUST revert!
    await expect(
      zkPool
        .connect(freshB1)
        .claimShieldedTokens(
          proof.pA, proof.pB, proof.pC, proof.root, proof.nullifierHash,
          await coin2.token.getAddress(), shieldAmt, 0n, freshB1.address, ethers.ZeroAddress, 0
        )
    ).to.be.revertedWithCustomError(zkPool, 'InvalidZkProof');

    // Audit H-05 & C-05: 2-tx Flap launch blocks MEV front-running AND refunds privately on expiry!
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const cfg = {
      name: 'Expire Test',
      symbol: 'EXP',
      meta: '{}',
      salt,
      quoteToken: await tUsdt.getAddress(),
      targetRaise: ethers.parseEther('1000'),
      saleDuration: 3600,
      vestingDuration: 3600,
      epochDuration: 300,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };
    const data = ethers.AbiCoder.defaultAbiCoder().encode(
      ['tuple(string name,string symbol,string meta,bytes32 salt,address quoteToken,uint256 targetRaise,uint256 saleDuration,uint256 vestingDuration,uint256 epochDuration,address vaultFactory,address platformTreasury)'],
      [cfg]
    );
    const saltFee = await portal.SALT_LOCK_FEE();
    await portal.connect(creator).newLauncher(await launcherFactory.getAddress(), data, { value: saltFee });
    const allL = await portal.getAllLaunchers();
    const expLauncher = await ethers.getContractAt('PoodfunGhostLauncher', allL[allL.length - 1]);

    // Audit H-05: Sniper trying to front-run creator's contributeShielded MUST revert Unauthorized!
    const sniperKey = ethers.Wallet.createRandom();
    const sniperSalt = ethers.hexlify(ethers.randomBytes(32));
    await tUsdt.connect(sniper).approve(await expLauncher.getAddress(), ethers.parseEther('1000'));
    await expect(
      expLauncher.connect(sniper).contributeShielded([makeCreatorCommitment(sniperKey.address, sniperSalt)], [ethers.parseEther('1000')])
    ).to.be.revertedWithCustomError(expLauncher, 'Unauthorized');

    // Creator contributes 50% (500 tUSDT), sale expires -> privately refunds 100% to freshB2 via EIP-712!
    const refKey = ethers.Wallet.createRandom();
    const refSalt = ethers.hexlify(ethers.randomBytes(32));
    await tUsdt.connect(creator).approve(await expLauncher.getAddress(), ethers.parseEther('500'));
    await expLauncher
      .connect(creator)
      .contributeShielded([makeCreatorCommitment(refKey.address, refSalt)], [ethers.parseEther('500')]);

    await advanceTime(3700);
    const latestTs = (await ethers.provider.getBlock('latest')).timestamp;
    const refSig = await signLauncherRefund({
      launcherAddress: await expLauncher.getAddress(),
      chainId,
      signerWallet: refKey,
      noteId: 0n,
      recipient: freshB2.address,
      deadline: latestTs + 3600,
    });
    const freshB2Before = await tUsdt.balanceOf(freshB2.address);
    await expLauncher.connect(relayer).refundExpired(0n, refSalt, freshB2.address, latestTs + 3600, refSig);
    expect((await tUsdt.balanceOf(freshB2.address)) - freshB2Before).to.equal(ethers.parseEther('500'));
  });
});
