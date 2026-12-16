const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ethers } = require('hardhat');
const snarkjs = require('snarkjs');
const { buildPoseidon } = require('circomlibjs');

const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const ZERO_VALUE = BigInt(ethers.keccak256(ethers.toUtf8Bytes('poodfun.zk.shielded.v3.zero'))) % SNARK_FIELD;
const TREE_DEPTH = 16;
const WASM_PATH = path.resolve(__dirname, '../../web/public/zk/shielded_claim.wasm');
const ZKEY_PATH = path.resolve(__dirname, '../../web/public/zk/shielded_claim_final.zkey');

const OFFICIAL_FLAP = {
  portal: '0x000042108465206185A077Edc3F3fd2b49060000',
  guardian: '0x00004d58290854c5E9880F4b5B1993c6Ad8b0000',
  tokenDockRouter: '0x000048E888aBf09f690a952E1b386b2D031a0000',
  verifiedTokenDock: '0x00004B06D90Df7a39491264744BF187D90Df0000',
  openTokenDock: '0x0000E34C74b9eC7b52F35528249Aa9C4AdE00000',
  taxTokenImpl: '0x7777c57ff7dc441c1715b2e36fa581c48B782222',
  v2Router: '0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3',
};

const coder = ethers.AbiCoder.defaultAbiCoder();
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
  return (
    BigInt(
      ethers.keccak256(
        coder.encode(['uint256', 'address', 'address', 'uint256'], [BigInt(chainId), zkPoolAddr, assetOrVault, BigInt(kind)])
      )
    ) % SNARK_FIELD
  );
}

async function fetchAllLeaves(zkPoolC) {
  const total = Number(await zkPoolC.leafCount());
  const leaves = [];
  for (let start = 0; start < total; start += 500) {
    const chunk = await zkPoolC.getLeaves(start, Math.min(500, total - start));
    for (const x of chunk) leaves.push(BigInt(x));
  }
  return leaves;
}

function buildMerkleProof(leaves, leafIndex) {
  const zeros = [ZERO_VALUE];
  for (let i = 1; i <= TREE_DEPTH; i++) zeros.push(pHash(zeros[i - 1], zeros[i - 1]));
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
      nextLevel.push(pHash(level[j * 2] ?? zeros[d], level[j * 2 + 1] ?? zeros[d]));
    }
    level = nextLevel;
    idx = Math.floor(idx / 2);
  }
  return { root: level.length > 0 ? level[0] : zeros[TREE_DEPTH], pathElements, pathIndices };
}

async function proveShieldedWithdraw({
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
    if (BigInt(changeNullifier) === BigInt(nullifier)) throw new Error('changeNullifier == nullifier');
    changeCommitment = pHash(pHash(pHash(changeSecret, changeNullifier), changeAmount), domain);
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
  const parsed = JSON.parse('[' + (await snarkjs.groth16.exportSolidityCallData(proof, publicSignals)) + ']');
  return { pA: parsed[0], pB: parsed[1], pC: parsed[2], root, nullifierHash, changeCommitment };
}

function encodeLaunchConfig(cfg) {
  return coder.encode(
    [
      'tuple(string name,string symbol,string meta,bytes32 salt,address quoteToken,uint256 targetRaise,uint256 saleDuration,uint256 vestingDuration,uint256 epochDuration,address vaultFactory,address platformTreasury)',
    ],
    [cfg]
  );
}

function makeRandomGhostNote() {
  const wallet = ethers.Wallet.createRandom();
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const commitment = ethers.keccak256(coder.encode(['address', 'bytes32'], [wallet.address, salt]));
  return { wallet, address: wallet.address, salt, commitment };
}

function makeLaunchSalt(label) {
  return ethers.keccak256(
    ethers.concat([ethers.toUtf8Bytes(`poodfun-v31zk:${label}:${Date.now()}:`), ethers.randomBytes(16)])
  );
}

async function waitTx(txPromise, label) {
  const tx = await txPromise;
  console.log(`  -> ${label}: ${tx.hash}`);
  const rcpt = await tx.wait(2);
  if (!rcpt || rcpt.status !== 1) throw new Error(`TX_REVERTED during "${label}" (${tx.hash})`);
  console.log(`     confirmed block ${rcpt.blockNumber} (gasUsed=${rcpt.gasUsed.toString()})`);
  return rcpt;
}

function extractEvent(contract, rcpt, eventName) {
  for (const log of rcpt.logs) {
    try {
      const parsed = contract.interface.parseLog(log);
      if (parsed && parsed.name === eventName) return parsed;
    } catch {}
  }
  throw new Error(`${eventName} event not found in receipt`);
}

function saveManifest(deployment) {
  const outPaths = [
    path.resolve(__dirname, '../deployments/bscTestnet.json'),
    path.resolve(__dirname, '../../web/src/lib/deployedContracts.json'),
  ];
  for (const p of outPaths) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(deployment, null, 2));
  }
}

async function main() {
  poseidon = await buildPoseidon();
  F = poseidon.F;

  const [deployer] = await ethers.getSigners();
  const net = await ethers.provider.getNetwork();
  if (Number(net.chainId) !== 97) throw new Error(`Expected BSC Testnet (97), got ${net.chainId}`);

  const prevManifestPath = path.resolve(__dirname, '../deployments/bscTestnet.json');
  const prevManifest = fs.existsSync(prevManifestPath) ? JSON.parse(fs.readFileSync(prevManifestPath, 'utf8')) : null;

  const feeData = await ethers.provider.getFeeData();
  const gasPrice = feeData.gasPrice || ethers.parseUnits('0.1', 'gwei');
  let nextNonce = await ethers.provider.getTransactionCount(deployer.address, 'pending');
  const takeNonce = () => nextNonce++;

  // Audit HIGH-3: Safe pre-flight staticCall before reclaiming fees, resync nonce on catch
  const oldPortalAddr = prevManifest?.interactiveTestnet?.PoodfunTestnetPortal;
  if (oldPortalAddr) {
    const oldBal = await ethers.provider.getBalance(oldPortalAddr);
    if (oldBal > ethers.parseEther('0.00005')) {
      try {
        const oldPortal = await ethers.getContractAt('PoodfunTestnetPortal', oldPortalAddr);
        await oldPortal.withdrawFees.staticCall(deployer.address);
        await waitTx(
          oldPortal.withdrawFees(deployer.address, { nonce: takeNonce(), gasPrice }),
          `Reclaim ${ethers.formatEther(oldBal)} tBNB from previous portal`
        );
      } catch {
        nextNonce = await ethers.provider.getTransactionCount(deployer.address, 'pending');
      }
    }
  }

  const bal = await ethers.provider.getBalance(deployer.address);
  const minBudget = 55_000_000n * gasPrice + ethers.parseEther('0.0025');
  console.log(`\n=== Poodfun v3.1.0 (Audit-Hardened Groth16 ZK-SNARK) BSC Testnet Deployment ===`);
  console.log(`Deployer: ${deployer.address} | Balance: ${ethers.formatEther(bal)} tBNB`);
  console.log(`GasPrice: ${ethers.formatUnits(gasPrice, 'gwei')} Gwei | Est. Min Budget: ${ethers.formatEther(minBudget)} tBNB`);
  if (bal < minBudget) {
    throw new Error(
      `Insufficient tBNB balance (${ethers.formatEther(bal)} tBNB). Top up at least ${ethers.formatEther(minBudget)} tBNB to ${deployer.address} before deploying v3.1.0.`
    );
  }

  // Dedicated independent Relayer wallet for seeded Groth16 ZK withdrawals (so buyer deployer is NEVER tx.from on claims!)
  const demoRelayer = ethers.Wallet.createRandom().connect(ethers.provider);
  await waitTx(
    deployer.sendTransaction({
      to: demoRelayer.address,
      value: ethers.parseEther('0.0006'),
      nonce: takeNonce(),
      gasPrice,
    }),
    `Fund independent ZK Relayer ${demoRelayer.address.slice(0, 10)}... (0.0006 tBNB)`
  );
  let relayerNonce = await ethers.provider.getTransactionCount(demoRelayer.address, 'pending');
  const takeRelayerNonce = () => relayerNonce++;

  const creationTxHashes = {};
  const deployment = {
    network: 'bscTestnet',
    chainId: 97,
    version: 'v3.1.0',
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    officialFlap: OFFICIAL_FLAP,
    zkPrivacy: {},
    canonicalFlapFactories: {},
    interactiveTestnet: {},
    quoteTokens: {
      tBNB: {
        address: ethers.ZeroAddress,
        name: 'Testnet BNB',
        symbol: 'tBNB',
        decimals: 18,
        priceUsd: 600,
        category: 'NATIVE',
        mainnetMirror: ethers.ZeroAddress,
      },
    },
    seededLaunches: [],
    creationTxHashes,
  };

  // [1/5] Deploy Audit-Hardened Groth16 ZK-SNARK Infrastructure
  console.log('\n[1/5] Deploying v3.1.0 Groth16 ZK-SNARK Infrastructure (Depth-16, 256-root history)...');
  const PoseidonT3 = await ethers.getContractFactory('PoodfunPoseidonT3');
  const Verifier = await ethers.getContractFactory('Groth16ShieldedClaimVerifier');
  const ZkPool = await ethers.getContractFactory('PoodfunZkShieldedPool');

  const poseidonC = await PoseidonT3.deploy({ nonce: takeNonce(), gasPrice });
  const rcPoseidon = await poseidonC.deploymentTransaction().wait(2);
  const poseidonAddr = await poseidonC.getAddress();
  creationTxHashes[poseidonAddr] = rcPoseidon.hash;
  console.log(`  PoodfunPoseidonT3:             ${poseidonAddr}`);

  const verifierC = await Verifier.deploy({ nonce: takeNonce(), gasPrice });
  const rcVerifier = await verifierC.deploymentTransaction().wait(2);
  const verifierAddr = await verifierC.getAddress();
  creationTxHashes[verifierAddr] = rcVerifier.hash;
  console.log(`  Groth16ShieldedClaimVerifier:  ${verifierAddr}`);

  const zkPoolC = await ZkPool.deploy(poseidonAddr, verifierAddr, { nonce: takeNonce(), gasPrice });
  const rcZkPool = await zkPoolC.deploymentTransaction().wait(2);
  const zkPoolAddr = await zkPoolC.getAddress();
  creationTxHashes[zkPoolAddr] = rcZkPool.hash;
  console.log(`  PoodfunZkShieldedPool (d=16):  ${zkPoolAddr}`);

  deployment.zkPrivacy = {
    PoodfunPoseidonT3: poseidonAddr,
    Groth16ShieldedClaimVerifier: verifierAddr,
    PoodfunZkShieldedPool: zkPoolAddr,
    treeDepth: TREE_DEPTH,
    rootHistorySize: 256,
    circuit: 'shielded_claim.circom',
  };
  saveManifest(deployment);

  const LauncherFactory = await ethers.getContractFactory('PoodfunGhostLauncherFactory');
  const VaultFactory = await ethers.getContractFactory('PoodfunGhostVaultFactory');
  const Dock = await ethers.getContractFactory('PoodfunTestnetTokenDock');
  const Portal = await ethers.getContractFactory('PoodfunTestnetPortal');
  const QuoteFaucet = await ethers.getContractFactory('PoodfunTestnetQuoteToken');

  // [2/5] Canonical Flap Pool Launch Factories (v3.1.0)
  console.log('\n[2/5] Deploying Canonical v3.1.0 Flap Pool Launch Factories...');
  const nCanLF = takeNonce();
  const nCanVF = takeNonce();
  const predCanonicalVF = ethers.getCreateAddress({ from: deployer.address, nonce: nCanVF });

  const canLF = await LauncherFactory.deploy(OFFICIAL_FLAP.portal, OFFICIAL_FLAP.guardian, predCanonicalVF, {
    nonce: nCanLF,
    gasPrice,
  });
  const rcptCanLF = await canLF.deploymentTransaction().wait(2);
  const canLFAddr = await canLF.getAddress();
  creationTxHashes[canLFAddr] = rcptCanLF.hash;
  console.log(`  Canonical LauncherFactory:     ${canLFAddr}`);

  const canVF = await VaultFactory.deploy(
    canLFAddr,
    ethers.ZeroAddress,
    ethers.ZeroAddress,
    ethers.ZeroAddress,
    zkPoolAddr,
    { nonce: nCanVF, gasPrice }
  );
  const rcptCanVF = await canVF.deploymentTransaction().wait(2);
  const canVFAddr = await canVF.getAddress();
  if (canVFAddr.toLowerCase() !== predCanonicalVF.toLowerCase()) throw new Error('Canonical VF nonce mismatch');
  creationTxHashes[canVFAddr] = rcptCanVF.hash;
  console.log(`  Canonical VaultFactory:        ${canVFAddr}`);

  await waitTx(
    zkPoolC.setFactoryAuthorized(canVFAddr, true, { nonce: takeNonce(), gasPrice }),
    'Authorize Canonical VaultFactory on ZkPool'
  );

  deployment.canonicalFlapFactories = {
    PoodfunGhostLauncherFactory: canLFAddr,
    PoodfunGhostLauncherBeacon: await canLF.beacon(),
    PoodfunGhostLauncherImpl: await canLF.beaconImplementation(),
    PoodfunGhostVaultFactory: canVFAddr,
    PoodfunGhostVaultBeacon: await canVF.beacon(),
    PoodfunGhostVaultImpl: await canVF.beaconImplementation(),
  };
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostLauncherBeacon] = rcptCanLF.hash;
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostLauncherImpl] = rcptCanLF.hash;
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostVaultBeacon] = rcptCanVF.hash;
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostVaultImpl] = rcptCanVF.hash;
  saveManifest(deployment);

  // [3/5] Interactive Testnet Hub (reusing verified TokenDock)
  console.log('\n[3/5] Deploying Interactive v3.1.0 BSC Testnet Hub...');
  let dockAddr = prevManifest?.interactiveTestnet?.PoodfunTestnetTokenDock;
  if (dockAddr && (await ethers.provider.getCode(dockAddr)) !== '0x') {
    if (prevManifest?.creationTxHashes?.[dockAddr]) creationTxHashes[dockAddr] = prevManifest.creationTxHashes[dockAddr];
    console.log(`  PoodfunTestnetTokenDock:       ${dockAddr} [REUSED]`);
  } else {
    const dock = await Dock.deploy({ nonce: takeNonce(), gasPrice });
    const rcptDock = await dock.deploymentTransaction().wait(2);
    dockAddr = await dock.getAddress();
    creationTxHashes[dockAddr] = rcptDock.hash;
  }

  const portal = await Portal.deploy(dockAddr, zkPoolAddr, { nonce: takeNonce(), gasPrice });
  const rcptPortal = await portal.deploymentTransaction().wait(2);
  const portalAddr = await portal.getAddress();
  creationTxHashes[portalAddr] = rcptPortal.hash;
  console.log(`  PoodfunTestnetPortal v3.1:     ${portalAddr}`);

  const nIntLF = takeNonce();
  const nIntVF = takeNonce();
  const predIntVF = ethers.getCreateAddress({ from: deployer.address, nonce: nIntVF });

  const intLF = await LauncherFactory.deploy(portalAddr, deployer.address, predIntVF, { nonce: nIntLF, gasPrice });
  const rcptIntLF = await intLF.deploymentTransaction().wait(2);
  const intLFAddr = await intLF.getAddress();
  creationTxHashes[intLFAddr] = rcptIntLF.hash;
  console.log(`  Interactive LauncherFac:       ${intLFAddr}`);

  const intVF = await VaultFactory.deploy(intLFAddr, portalAddr, deployer.address, dockAddr, zkPoolAddr, {
    nonce: nIntVF,
    gasPrice,
  });
  const rcptIntVF = await intVF.deploymentTransaction().wait(2);
  const intVFAddr = await intVF.getAddress();
  if (intVFAddr.toLowerCase() !== predIntVF.toLowerCase()) throw new Error('Interactive VF nonce mismatch');
  creationTxHashes[intVFAddr] = rcptIntVF.hash;
  console.log(`  Interactive VaultFac:          ${intVFAddr}`);

  await waitTx(
    portal.setLauncherFactoryEnabled(intLFAddr, true, { nonce: takeNonce(), gasPrice }),
    'Enable interactive v3.1 LauncherFactory'
  );
  await waitTx(
    zkPoolC.setFactoryAuthorized(intVFAddr, true, { nonce: takeNonce(), gasPrice }),
    'Authorize Interactive VaultFactory on ZkPool'
  );

  const saltFee = await portal.SALT_LOCK_FEE();
  deployment.interactiveTestnet = {
    PoodfunTestnetTokenDock: dockAddr,
    PoodfunTestnetPortal: portalAddr,
    PoodfunGhostLauncherFactory: intLFAddr,
    PoodfunGhostLauncherBeacon: await intLF.beacon(),
    PoodfunGhostLauncherImpl: await intLF.beaconImplementation(),
    PoodfunGhostVaultFactory: intVFAddr,
    PoodfunGhostVaultBeacon: await intVF.beacon(),
    PoodfunGhostVaultImpl: await intVF.beaconImplementation(),
    saltLockFeeWei: saltFee.toString(),
  };
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostLauncherBeacon] = rcptIntLF.hash;
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostLauncherImpl] = rcptIntLF.hash;
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostVaultBeacon] = rcptIntVF.hash;
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostVaultImpl] = rcptIntVF.hash;
  saveManifest(deployment);

  // [4/5] Reuse Verified Multi-Pair Quote Faucets
  console.log('\n[4/5] Wiring Multi-Pair Quote Faucets...');
  const quoteSpecs = [
    { key: 'tUSDT', name: 'Testnet Tether USD', symbol: 'tUSDT', drip: '5000', priceUsd: '1', category: 'STABLECOIN', mainnetMirror: '0x55d398326f99059fF775485246999027B3197955' },
    { key: 'tUSD1', name: 'Testnet World Liberty USD1', symbol: 'tUSD1', drip: '5000', priceUsd: '1', category: 'STABLECOIN', mainnetMirror: '0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d' },
    { key: 'tTSLAon', name: 'Testnet Ondo Tesla Token', symbol: 'tTSLAon', drip: '100', priceUsd: '260', category: 'STOCK_RWA', mainnetMirror: '0x2494b603319d4d9f9715c9f4496d9e0364b59d93' },
    { key: 'tNVDAon', name: 'Testnet Ondo NVIDIA Token', symbol: 'tNVDAon', drip: '200', priceUsd: '135', category: 'STOCK_RWA', mainnetMirror: '0xa9ee28c80f960b889dfbd1902055218cba016f75' },
    { key: 'tAAPLon', name: 'Testnet Ondo Apple Token', symbol: 'tAAPLon', drip: '100', priceUsd: '230', category: 'STOCK_RWA', mainnetMirror: '0x390a684ef9cade28a7ad0dfa61ab1eb3842618c4' },
  ];
  const quoteInstances = {};
  for (const spec of quoteSpecs) {
    const existing = prevManifest?.quoteTokens?.[spec.key]?.address;
    let c, addr;
    if (existing && (await ethers.provider.getCode(existing)) !== '0x') {
      c = await ethers.getContractAt('PoodfunTestnetQuoteToken', existing);
      addr = existing;
      if (prevManifest?.creationTxHashes?.[addr]) creationTxHashes[addr] = prevManifest.creationTxHashes[addr];
      console.log(`  ${spec.symbol.padEnd(8)}: ${addr} [REUSED]`);
    } else {
      c = await QuoteFaucet.deploy(
        spec.name,
        spec.symbol,
        ethers.parseEther(spec.drip),
        ethers.parseEther(spec.priceUsd),
        spec.category,
        { nonce: takeNonce(), gasPrice }
      );
      const rcpt = await c.deploymentTransaction().wait(2);
      addr = await c.getAddress();
      creationTxHashes[addr] = rcpt.hash;
    }
    quoteInstances[spec.key] = c;
    deployment.quoteTokens[spec.key] = {
      address: addr,
      name: spec.name,
      symbol: spec.symbol,
      decimals: 18,
      drip: spec.drip,
      priceUsd: Number(spec.priceUsd),
      category: spec.category,
      mainnetMirror: spec.mainnetMirror,
    };
  }
  saveManifest(deployment);

  if ((await quoteInstances.tTSLAon.balanceOf(deployer.address)) < ethers.parseEther('180')) {
    await waitTx(quoteInstances.tTSLAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tTSLAon');
    await waitTx(quoteInstances.tTSLAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tTSLAon #2');
  }
  if ((await quoteInstances.tNVDAon.balanceOf(deployer.address)) < ethers.parseEther('260')) {
    await waitTx(quoteInstances.tNVDAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tNVDAon');
    await waitTx(quoteInstances.tNVDAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tNVDAon #2');
  }
  if ((await quoteInstances.tUSDT.balanceOf(deployer.address)) < ethers.parseEther('3500')) {
    await waitTx(quoteInstances.tUSDT.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tUSDT');
  }

  // [5/5] Seed 4 Flagship v3.1.0 Coins with Independent-Relayer Groth16 ZK Claims + ZK Reward Smoke Test!
  console.log('\n[5/5] Seeding 4 Live v3.1.0 Flagship Launches with REAL Depth-16 Groth16 ZK Proofs...');

  async function seedLaunch({
    name,
    symbol,
    quoteKey,
    quoteTokenAddr,
    targetRaise,
    buyZkAmt,
    buyStdAmt,
    metaObj,
    vestDur = 30 * 86400,
    epDur = 86400,
    testRewardClaim = false,
  }) {
    const cfg = {
      name,
      symbol,
      meta: JSON.stringify(metaObj),
      salt: makeLaunchSalt(symbol.toLowerCase()),
      quoteToken: quoteTokenAddr,
      targetRaise,
      saleDuration: 7 * 86400,
      vestingDuration: vestDur,
      epochDuration: epDur,
      vaultFactory: intVFAddr,
      platformTreasury: deployer.address,
    };
    const isNative = quoteTokenAddr === ethers.ZeroAddress;
    if (!isNative) {
      await waitTx(quoteInstances[quoteKey].approve(portalAddr, targetRaise, { nonce: takeNonce(), gasPrice }), `Approve ${symbol} LP`);
    }
    const notes = [makeRandomGhostNote(), makeRandomGhostNote()];
    const half = targetRaise / 2n;
    const rcptLaunch = await waitTx(
      portal.instantLaunchCoin(
        intLFAddr,
        encodeLaunchConfig(cfg),
        notes.map((n) => n.commitment),
        [half, targetRaise - half],
        { value: isNative ? saltFee + targetRaise : saltFee, nonce: takeNonce(), gasPrice }
      ),
      `v3.1 Instant Launch ${symbol} (${quoteKey})`
    );
    const launcherAddr = extractEvent(portal, rcptLaunch, 'FlapNewLauncherCreated').args.launcher;
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', launcherAddr);
    const tokenAddr = await launcher.token();
    const poolAddr = await launcher.pool();
    const vaultAddr = await launcher.vault();
    creationTxHashes[tokenAddr] = rcptLaunch.hash;
    creationTxHashes[poolAddr] = rcptLaunch.hash;

    const pool = await ethers.getContractAt('PoodfunV2AmmPool', poolAddr);
    const vault = await ethers.getContractAt('PoodfunGhostVault', vaultAddr);
    const tok = await ethers.getContractAt('PoodfunLaunchedToken', tokenAddr);
    if (!isNative) {
      await waitTx(
        quoteInstances[quoteKey].approve(poolAddr, buyZkAmt * 2n + buyStdAmt, { nonce: takeNonce(), gasPrice }),
        `Approve ${symbol} swaps`
      );
    }

    const tSec = randomField();
    const tNul = randomField();
    const rSec = randomField();
    const rNul = randomField();
    const rcZk1 = await waitTx(
      pool.buyShieldedZk(buyZkAmt, 1n, pHash(tSec, tNul), pHash(rSec, rNul), {
        value: isNative ? buyZkAmt : 0n,
        nonce: takeNonce(),
        gasPrice,
      }),
      `${symbol} Depth-16 Groth16 ZK Private Buy #1`
    );
    const zkEv = extractEvent(pool, rcZk1, 'ZkShieldedBuy');

    await waitTx(
      pool.buyShieldedZk(buyZkAmt, 1n, pHash(randomField(), randomField()), pHash(randomField(), randomField()), {
        value: isNative ? buyZkAmt : 0n,
        nonce: takeNonce(),
        gasPrice,
      }),
      `${symbol} Depth-16 Groth16 ZK Private Buy #2 (anonymity set growth)`
    );

    // REAL Groth16 Anti-Fingerprint Partial Claim via INDEPENDENT BOUND RELAYER (zero link to buyer deployer!)
    const allLeaves = await fetchAllLeaves(zkPoolC);
    const tokenDomain = computeDomain(97, zkPoolAddr, tokenAddr, 1);
    const shieldedAmt = zkEv.args.tokensShielded;
    let roundWithdraw = (shieldedAmt / 2n / 10n ** 18n) * 10n ** 18n;
    if (roundWithdraw === 0n) roundWithdraw = shieldedAmt / 2n || shieldedAmt;
    let chNul = randomField();
    while (chNul === tNul) chNul = randomField();

    const freshRecipient = ethers.Wallet.createRandom().address;
    const proof = await proveShieldedWithdraw({
      leaves: allLeaves,
      leafIndex: Number(zkEv.args.tokenLeafIndex),
      secret: tSec,
      nullifier: tNul,
      noteAmount: shieldedAmt,
      domain: tokenDomain,
      withdrawAmount: roundWithdraw,
      changeSecret: randomField(),
      changeNullifier: chNul,
      recipient: freshRecipient,
      relayer: demoRelayer.address,
      relayerFeeBps: 50,
    });
    await waitTx(
      zkPoolC
        .connect(demoRelayer)
        .claimShieldedTokens(
          proof.pA,
          proof.pB,
          proof.pC,
          proof.root,
          proof.nullifierHash,
          tokenAddr,
          roundWithdraw,
          proof.changeCommitment,
          freshRecipient,
          demoRelayer.address,
          50,
          { nonce: takeRelayerNonce(), gasPrice }
        ),
      `${symbol} Independent-Relayer Groth16 Partial Claim -> fresh ${freshRecipient.slice(0, 10)}...`
    );

    if (testRewardClaim) {
      const rewLeaves = await fetchAllLeaves(zkPoolC);
      const rewDomain = computeDomain(97, zkPoolAddr, vaultAddr, 2);
      const rewShares = zkEv.args.rewardShares;
      const freshRewRecipient = ethers.Wallet.createRandom().address;
      const rewProof = await proveShieldedWithdraw({
        leaves: rewLeaves,
        leafIndex: Number(zkEv.args.rewardLeafIndex),
        secret: rSec,
        nullifier: rNul,
        noteAmount: rewShares,
        domain: rewDomain,
        withdrawAmount: rewShares,
        changeSecret: 0n,
        changeNullifier: 0n,
        recipient: freshRewRecipient,
        relayer: demoRelayer.address,
        relayerFeeBps: 50,
      });
      await waitTx(
        vault
          .connect(demoRelayer)
          .claimZkReward(
            rewProof.pA,
            rewProof.pB,
            rewProof.pC,
            rewProof.root,
            rewProof.nullifierHash,
            rewShares,
            0n,
            freshRewRecipient,
            demoRelayer.address,
            50,
            { nonce: takeRelayerNonce(), gasPrice }
          ),
        `${symbol} Independent-Relayer Groth16 ZK Quote Reward Claim -> fresh ${freshRewRecipient.slice(0, 10)}...`
      );
    }

    await waitTx(pool.swapBuy(buyStdAmt, 1n, { value: isNative ? buyStdAmt : 0n, nonce: takeNonce(), gasPrice }), `${symbol} Standard Buy`);
    const sellAmt = (await tok.balanceOf(deployer.address)) / 3n;
    if (sellAmt > 0n) {
      await waitTx(tok.approve(poolAddr, sellAmt, { nonce: takeNonce(), gasPrice }), `Approve ${symbol} Sell`);
      await waitTx(pool.swapSell(sellAmt, 1n, { nonce: takeNonce(), gasPrice }), `${symbol} Sell`);
    }

    deployment.seededLaunches.push({ name, symbol, quote: quoteKey, launcher: launcherAddr, token: tokenAddr, pool: poolAddr, vault: vaultAddr, status: 'LIVE_V2' });
    saveManifest(deployment);
  }

  await seedLaunch({
    name: 'Poodfun Genesis',
    symbol: 'POODG',
    quoteKey: 'tBNB',
    quoteTokenAddr: ethers.ZeroAddress,
    targetRaise: ethers.parseEther('0.0004'),
    buyZkAmt: ethers.parseEther('0.0001'),
    buyStdAmt: ethers.parseEther('0.0001'),
    testRewardClaim: true,
    metaObj: {
      tagline: 'Flagship Groth16 ZK BNB Launch — Depth-16 Poseidon Merkle Pool, Anti-Fingerprint Claims & 2% Fee',
      category: 'Native BNB · ZK',
      accent: '#52e3be',
      image: '/tokens/poodg.png',
      twitter: 'https://x.com/poodfun',
      telegram: 'https://t.me/poodfun',
      website: 'https://poodfun.tiny-farm.xyz',
    },
  });

  await seedLaunch({
    name: 'Aether Robotics',
    symbol: 'AETHR',
    quoteKey: 'tTSLAon',
    quoteTokenAddr: await quoteInstances.tTSLAon.getAddress(),
    targetRaise: ethers.parseEther('100'),
    buyZkAmt: ethers.parseEther('25'),
    buyStdAmt: ethers.parseEther('20'),
    metaObj: {
      tagline: 'Autonomous Robotics Paired With Ondo TSLAon Stock — Groth16 ZK Private Pool & 2% All-in-One Fee',
      category: 'AI · Stock Pair',
      accent: '#5cc8f5',
      image: '/tokens/aethr.png',
      twitter: 'https://x.com/poodfun',
      website: 'https://poodfun.tiny-farm.xyz',
    },
  });

  await seedLaunch({
    name: 'Helios Compute',
    symbol: 'HLC',
    quoteKey: 'tNVDAon',
    quoteTokenAddr: await quoteInstances.tNVDAon.getAddress(),
    targetRaise: ethers.parseEther('160'),
    buyZkAmt: ethers.parseEther('35'),
    buyStdAmt: ethers.parseEther('30'),
    metaObj: {
      tagline: 'Decentralized GPU Network Paired With Ondo NVDAon Stock — Groth16 ZK Pool & Symmetric <=2%/24h Guard',
      category: 'DePIN · Stock Pair',
      accent: '#48dfa8',
      image: '/tokens/hlc.png',
    },
  });

  await seedLaunch({
    name: 'Kestrel AI',
    symbol: 'KSTL',
    quoteKey: 'tUSDT',
    quoteTokenAddr: await quoteInstances.tUSDT.getAddress(),
    targetRaise: ethers.parseEther('2000'),
    buyZkAmt: ethers.parseEther('250'),
    buyStdAmt: ethers.parseEther('200'),
    vestDur: 3600,
    epDur: 300,
    metaObj: {
      tagline: 'Autonomous AI Agents Paired With Tether USD — 1h Fast Demo Vesting, Groth16 ZK Pool & ERC-4626 Rewards',
      category: 'AI Agents · USD',
      accent: '#60A5FA',
      image: '/tokens/kstl.png',
      twitter: 'https://x.com/poodfun',
      telegram: 'https://t.me/poodfun',
    },
  });

  const endBal = await ethers.provider.getBalance(deployer.address);
  console.log('\n=== Poodfun v3.1.0 (Audit-Hardened Groth16 ZK-SNARK) Deployment Complete! ===');
  console.log(`Remaining deployer balance: ${ethers.formatEther(endBal)} tBNB`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
