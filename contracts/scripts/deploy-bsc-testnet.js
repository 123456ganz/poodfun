const fs = require('fs');
const path = require('path');
const { ethers } = require('hardhat');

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

function encodeLaunchConfig(cfg) {
  return coder.encode(
    [
      'tuple(string name,string symbol,string meta,bytes32 salt,address quoteToken,uint256 targetRaise,uint256 saleDuration,uint256 vestingDuration,uint256 epochDuration,address vaultFactory,address platformTreasury)',
    ],
    [cfg]
  );
}

// Random fresh Ghost Notes for testnet demo seeding (no hardcoded public keys committed to git!)
function makeRandomGhostNote() {
  const wallet = ethers.Wallet.createRandom();
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const commitment = ethers.keccak256(coder.encode(['address', 'bytes32'], [wallet.address, salt]));
  return { address: wallet.address, salt, commitment };
}

function makeLaunchSalt(label) {
  return ethers.keccak256(
    ethers.concat([ethers.toUtf8Bytes(`poodfun:${label}:${Date.now()}:`), ethers.randomBytes(16)])
  );
}

async function waitTx(txPromise, label) {
  const tx = await txPromise;
  console.log(`  -> ${label}: ${tx.hash}`);
  const rcpt = await tx.wait(2);
  if (!rcpt || rcpt.status !== 1) {
    throw new Error(`TX_REVERTED during "${label}" (${tx.hash})`);
  }
  console.log(`     confirmed block ${rcpt.blockNumber} (gasUsed=${rcpt.gasUsed.toString()})`);
  return rcpt;
}

function extractLauncherFromReceipt(portal, rcpt) {
  for (const log of rcpt.logs) {
    try {
      const parsed = portal.interface.parseLog(log);
      if (parsed && parsed.name === 'FlapNewLauncherCreated') {
        return parsed.args.launcher;
      }
    } catch {
      // ignore non-matching logs
    }
  }
  throw new Error('FlapNewLauncherCreated event not found in receipt');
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
  const [deployer] = await ethers.getSigners();
  const net = await ethers.provider.getNetwork();
  const bal = await ethers.provider.getBalance(deployer.address);
  const feeData = await ethers.provider.getFeeData();
  const rawGasPrice = feeData.gasPrice || ethers.parseUnits('0.1', 'gwei');
  // Pin legacy gasPrice explicitly on every tx so actual BSC Testnet cost matches gasPrice (not 10x EIP-1559 maxFeePerGas!)
  const gasPrice = rawGasPrice;
  const estNeeded = gasPrice * 30_000_000n + ethers.parseEther('0.004');

  console.log(`\n=== Poodfun v1.3 Instant Shielded Launch BSC Testnet Deployment ===`);
  console.log(`Network:   chainId=${net.chainId}`);
  console.log(`Deployer:  ${deployer.address}`);
  console.log(`Balance:   ${ethers.formatEther(bal)} tBNB`);
  console.log(`GasPrice:  ${ethers.formatUnits(gasPrice, 'gwei')} Gwei (pinned legacy type-0)`);
  console.log(`EstNeeded: ${ethers.formatEther(estNeeded)} tBNB`);

  if (Number(net.chainId) !== 97) {
    throw new Error(`Refusing to deploy: expected BSC Testnet (97), got ${net.chainId}`);
  }
  if (bal < estNeeded) {
    throw new Error(
      `INSUFFICIENT_TBNB: Need ~${ethers.formatEther(estNeeded)} tBNB (have ${ethers.formatEther(bal)} tBNB)`
    );
  }

  let nextNonce = await ethers.provider.getTransactionCount(deployer.address, 'pending');
  const txOpts = (extra = {}) => ({ nonce: nextNonce++, gasPrice, ...extra });
  const takeNonce = () => nextNonce++;

  const prevManifestPath = path.resolve(__dirname, '../deployments/bscTestnet.json');
  const prevManifest = fs.existsSync(prevManifestPath) ? JSON.parse(fs.readFileSync(prevManifestPath, 'utf8')) : null;

  const creationTxHashes = {};
  const deployment = {
    network: 'bscTestnet',
    chainId: 97,
    version: 'v1.3.0',
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    officialFlap: OFFICIAL_FLAP,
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

  const LauncherFactory = await ethers.getContractFactory('PoodfunGhostLauncherFactory');
  const VaultFactory = await ethers.getContractFactory('PoodfunGhostVaultFactory');
  const Dock = await ethers.getContractFactory('PoodfunTestnetTokenDock');
  const Portal = await ethers.getContractFactory('PoodfunTestnetPortal');
  const QuoteFaucet = await ethers.getContractFactory('PoodfunTestnetQuoteToken');

  // 1. Canonical Flap Factories (explicit deterministic nonces!)
  console.log('\n[1/4] Deploying Canonical Flap Pool Launch Factories...');
  const nCanLF = takeNonce();
  const nCanVF = takeNonce();
  const predCanonicalVaultFactory = ethers.getCreateAddress({ from: deployer.address, nonce: nCanVF });

  const canonicalLauncherFactory = await LauncherFactory.deploy(
    OFFICIAL_FLAP.portal,
    OFFICIAL_FLAP.guardian,
    predCanonicalVaultFactory,
    { nonce: nCanLF, gasPrice }
  );
  const rcptCanLF = await canonicalLauncherFactory.deploymentTransaction().wait(2);
  const canonicalLauncherFactoryAddr = await canonicalLauncherFactory.getAddress();
  creationTxHashes[canonicalLauncherFactoryAddr] = rcptCanLF.hash;
  console.log(`  Canonical PoodfunGhostLauncherFactory: ${canonicalLauncherFactoryAddr}`);

  const canonicalVaultFactory = await VaultFactory.deploy(
    canonicalLauncherFactoryAddr,
    ethers.ZeroAddress,
    ethers.ZeroAddress,
    ethers.ZeroAddress,
    { nonce: nCanVF, gasPrice }
  );
  const rcptCanVF = await canonicalVaultFactory.deploymentTransaction().wait(2);
  const canonicalVaultFactoryAddr = await canonicalVaultFactory.getAddress();
  if (canonicalVaultFactoryAddr.toLowerCase() !== predCanonicalVaultFactory.toLowerCase()) {
    throw new Error(`Canonical VaultFactory nonce mismatch`);
  }
  creationTxHashes[canonicalVaultFactoryAddr] = rcptCanVF.hash;
  console.log(`  Canonical PoodfunGhostVaultFactory:    ${canonicalVaultFactoryAddr}`);

  deployment.canonicalFlapFactories = {
    PoodfunGhostLauncherFactory: canonicalLauncherFactoryAddr,
    PoodfunGhostLauncherBeacon: await canonicalLauncherFactory.beacon(),
    PoodfunGhostLauncherImpl: await canonicalLauncherFactory.beaconImplementation(),
    PoodfunGhostVaultFactory: canonicalVaultFactoryAddr,
    PoodfunGhostVaultBeacon: await canonicalVaultFactory.beacon(),
    PoodfunGhostVaultImpl: await canonicalVaultFactory.beaconImplementation(),
  };
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostLauncherBeacon] = rcptCanLF.hash;
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostLauncherImpl] = rcptCanLF.hash;
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostVaultBeacon] = rcptCanVF.hash;
  creationTxHashes[deployment.canonicalFlapFactories.PoodfunGhostVaultImpl] = rcptCanVF.hash;
  saveManifest(deployment);

  // 2. Interactive Testnet Runner
  console.log('\n[2/4] Deploying Interactive BSC Testnet Runner...');
  const dock = await Dock.deploy(txOpts());
  const rcptDock = await dock.deploymentTransaction().wait(2);
  const dockAddr = await dock.getAddress();
  creationTxHashes[dockAddr] = rcptDock.hash;
  console.log(`  PoodfunTestnetTokenDock: ${dockAddr}`);

  const portal = await Portal.deploy(dockAddr, txOpts());
  const rcptPortal = await portal.deploymentTransaction().wait(2);
  const portalAddr = await portal.getAddress();
  creationTxHashes[portalAddr] = rcptPortal.hash;
  console.log(`  PoodfunTestnetPortal:    ${portalAddr}`);

  const nIntLF = takeNonce();
  const nIntVF = takeNonce();
  const predInteractiveVaultFactory = ethers.getCreateAddress({ from: deployer.address, nonce: nIntVF });

  const interactiveLauncherFactory = await LauncherFactory.deploy(
    portalAddr,
    deployer.address,
    predInteractiveVaultFactory,
    { nonce: nIntLF, gasPrice }
  );
  const rcptIntLF = await interactiveLauncherFactory.deploymentTransaction().wait(2);
  const interactiveLauncherFactoryAddr = await interactiveLauncherFactory.getAddress();
  creationTxHashes[interactiveLauncherFactoryAddr] = rcptIntLF.hash;
  console.log(`  Interactive PoodfunGhostLauncherFactory: ${interactiveLauncherFactoryAddr}`);

  const interactiveVaultFactory = await VaultFactory.deploy(
    interactiveLauncherFactoryAddr,
    portalAddr,
    deployer.address,
    dockAddr,
    { nonce: nIntVF, gasPrice }
  );
  const rcptIntVF = await interactiveVaultFactory.deploymentTransaction().wait(2);
  const interactiveVaultFactoryAddr = await interactiveVaultFactory.getAddress();
  if (interactiveVaultFactoryAddr.toLowerCase() !== predInteractiveVaultFactory.toLowerCase()) {
    throw new Error(`Interactive VaultFactory nonce mismatch`);
  }
  creationTxHashes[interactiveVaultFactoryAddr] = rcptIntVF.hash;
  console.log(`  Interactive PoodfunGhostVaultFactory:    ${interactiveVaultFactoryAddr}`);

  await waitTx(
    portal.setLauncherFactoryEnabled(interactiveLauncherFactoryAddr, true, { nonce: takeNonce() }),
    'Enable interactive LauncherFactory on Portal'
  );

  const saltFee = await portal.SALT_LOCK_FEE();
  deployment.interactiveTestnet = {
    PoodfunTestnetTokenDock: dockAddr,
    PoodfunTestnetPortal: portalAddr,
    PoodfunGhostLauncherFactory: interactiveLauncherFactoryAddr,
    PoodfunGhostLauncherBeacon: await interactiveLauncherFactory.beacon(),
    PoodfunGhostLauncherImpl: await interactiveLauncherFactory.beaconImplementation(),
    PoodfunGhostVaultFactory: interactiveVaultFactoryAddr,
    PoodfunGhostVaultBeacon: await interactiveVaultFactory.beacon(),
    PoodfunGhostVaultImpl: await interactiveVaultFactory.beaconImplementation(),
    saltLockFeeWei: saltFee.toString(),
  };
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostLauncherBeacon] = rcptIntLF.hash;
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostLauncherImpl] = rcptIntLF.hash;
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostVaultBeacon] = rcptIntVF.hash;
  creationTxHashes[deployment.interactiveTestnet.PoodfunGhostVaultImpl] = rcptIntVF.hash;
  saveManifest(deployment);

  // 3. Multi-Pair Quote Faucets (reuse already-deployed & verified v1.2 faucets to save gas and preserve user balances!)
  console.log('\n[3/4] Wiring Multi-Pair Quote Faucets...');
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
    let c;
    let addr;
    if (existing && (await ethers.provider.getCode(existing)) !== '0x') {
      c = await ethers.getContractAt('PoodfunTestnetQuoteToken', existing);
      addr = existing;
      if (prevManifest?.creationTxHashes?.[addr]) {
        creationTxHashes[addr] = prevManifest.creationTxHashes[addr];
      }
      console.log(`  ${spec.symbol.padEnd(8)} (${spec.category}): ${addr} [REUSED]`);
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
      console.log(`  ${spec.symbol.padEnd(8)} (${spec.category}): ${addr} [DEPLOYED]`);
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

  // Ensure deployer has fresh faucet balances for seeding
  if ((await quoteInstances.tTSLAon.balanceOf(deployer.address)) < ethers.parseEther('250')) {
    await waitTx(quoteInstances.tTSLAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tTSLAon for seeding');
    await waitTx(quoteInstances.tTSLAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tTSLAon #2');
  }
  if ((await quoteInstances.tNVDAon.balanceOf(deployer.address)) < ethers.parseEther('350')) {
    await waitTx(quoteInstances.tNVDAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tNVDAon for seeding');
    await waitTx(quoteInstances.tNVDAon.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tNVDAon #2');
  }
  if ((await quoteInstances.tUSD1.balanceOf(deployer.address)) < ethers.parseEther('2000')) {
    await waitTx(quoteInstances.tUSD1.claimFaucet({ nonce: takeNonce(), gasPrice }), 'Mint tUSD1 for seeding');
  }

  // 4. Seed 4 Live Flagship Launches (3 Instant 1-Click Live V2 + 1 Optional Ghost Seed Curve!)
  console.log('\n[4/4] Seeding 4 Live v1.3 Flagship Launches on BSC Testnet...');

  // Launch #1: POODG / tBNB (1-CLICK INSTANT LIVE V2 — 80% Public Float!)
  {
    const targetRaise = ethers.parseEther('0.002');
    const cfg = {
      name: 'Poodfun Genesis',
      symbol: 'POODG',
      meta: JSON.stringify({
        tagline: 'Flagship Instant Shielded BNB Launch — 80% Live V2 Public Pool (LP Burned) & 1-Click Stealth Buy',
        category: 'DeFi / Privacy',
        accent: '#52e3be',
        image: '/tokens/poodg.png',
      }),
      salt: makeLaunchSalt('poodg-v13'),
      quoteToken: ethers.ZeroAddress,
      targetRaise,
      saleDuration: 7 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: interactiveVaultFactoryAddr,
      platformTreasury: deployer.address,
    };
    const notes = [0, 1, 2, 3].map(() => makeRandomGhostNote());
    const rcptLaunch = await waitTx(
      portal.instantLaunchCoin(
        interactiveLauncherFactoryAddr,
        encodeLaunchConfig(cfg),
        notes.map((n) => n.commitment),
        [0, 1, 2, 3].map(() => ethers.parseEther('0.0005')),
        { value: saltFee + targetRaise, nonce: takeNonce(), gasPrice }
      ),
      '1-Click Instant Launch #1 POODG (tBNB -> 80% V2 Pool)'
    );
    const launcherAddr = extractLauncherFromReceipt(portal, rcptLaunch);
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', launcherAddr);

    const tokenAddr = await launcher.token();
    const poolAddr = await launcher.pool();
    const vaultAddr = await launcher.vault();
    creationTxHashes[tokenAddr] = rcptLaunch.hash;
    creationTxHashes[poolAddr] = rcptLaunch.hash;
    const pool = await ethers.getContractAt('PoodfunV2AmmPool', poolAddr);
    const tok = await ethers.getContractAt('PoodfunLaunchedToken', tokenAddr);
    const stealthAddr = ethers.Wallet.createRandom().address;

    await waitTx(pool.swapBuy(ethers.parseEther('0.0004'), 1n, { value: ethers.parseEther('0.0004'), nonce: takeNonce(), gasPrice }), 'POODG Buy #1');
    await waitTx(pool.swapBuyTo(ethers.parseEther('0.0006'), 1n, stealthAddr, { value: ethers.parseEther('0.0006'), nonce: takeNonce(), gasPrice }), 'POODG Shielded Buy #2');
    const sellAmt = (await tok.balanceOf(deployer.address)) / 3n;
    await waitTx(tok.approve(poolAddr, sellAmt, { nonce: takeNonce(), gasPrice }), 'POODG Approve Sell');
    await waitTx(pool.swapSell(sellAmt, 1n, { nonce: takeNonce(), gasPrice }), 'POODG Sell #1');

    deployment.seededLaunches.push({ name: 'Poodfun Genesis', symbol: 'POODG', quote: 'tBNB', launcher: launcherAddr, token: tokenAddr, pool: poolAddr, vault: vaultAddr, status: 'LIVE_V2' });
    saveManifest(deployment);
  }

  // Launch #2: AETHR / tTSLAon (1-CLICK INSTANT LIVE V2 Stock Pair!)
  {
    const tsla = quoteInstances.tTSLAon;
    const targetRaise = ethers.parseEther('100');
    const cfg = {
      name: 'Aether Robotics',
      symbol: 'AETHR',
      meta: JSON.stringify({
        tagline: 'Autonomous Robotics Paired Against Real Ondo TSLAon Stock Liquidity — 80% V2 Public Float',
        category: 'AI / Stock Pair',
        accent: '#5cc8f5',
        image: '/tokens/aethr.png',
      }),
      salt: makeLaunchSalt('aethr-v13'),
      quoteToken: await tsla.getAddress(),
      targetRaise,
      saleDuration: 7 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: interactiveVaultFactoryAddr,
      platformTreasury: deployer.address,
    };
    await waitTx(tsla.approve(portalAddr, targetRaise, { nonce: takeNonce(), gasPrice }), 'Approve 100 tTSLAon for Instant Launch');
    const notes = [0, 1, 2, 3, 4].map(() => makeRandomGhostNote());
    const rcptLaunch = await waitTx(
      portal.instantLaunchCoin(
        interactiveLauncherFactoryAddr,
        encodeLaunchConfig(cfg),
        notes.map((n) => n.commitment),
        [0, 1, 2, 3, 4].map(() => ethers.parseEther('20')),
        { value: saltFee, nonce: takeNonce(), gasPrice }
      ),
      '1-Click Instant Launch #2 AETHR (tTSLAon -> 80% V2 Pool)'
    );
    const launcherAddr = extractLauncherFromReceipt(portal, rcptLaunch);
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', launcherAddr);

    const tokenAddr = await launcher.token();
    const poolAddr = await launcher.pool();
    const vaultAddr = await launcher.vault();
    creationTxHashes[tokenAddr] = rcptLaunch.hash;
    creationTxHashes[poolAddr] = rcptLaunch.hash;
    const pool = await ethers.getContractAt('PoodfunV2AmmPool', poolAddr);
    const tok = await ethers.getContractAt('PoodfunLaunchedToken', tokenAddr);
    const stealthAddr = ethers.Wallet.createRandom().address;

    await waitTx(tsla.approve(poolAddr, ethers.parseEther('120'), { nonce: takeNonce(), gasPrice }), 'Approve tTSLAon for swaps');
    await waitTx(pool.swapBuy(ethers.parseEther('25'), 1n, { nonce: takeNonce(), gasPrice }), 'AETHR Buy 25 tTSLAon');
    await waitTx(pool.swapBuyTo(ethers.parseEther('40'), 1n, stealthAddr, { nonce: takeNonce(), gasPrice }), 'AETHR Shielded Buy 40 tTSLAon');
    const sellAethr = (await tok.balanceOf(deployer.address)) / 4n;
    await waitTx(tok.approve(poolAddr, sellAethr, { nonce: takeNonce(), gasPrice }), 'Approve AETHR Sell');
    await waitTx(pool.swapSell(sellAethr, 1n, { nonce: takeNonce(), gasPrice }), 'AETHR Sell');
    await waitTx(pool.swapBuy(ethers.parseEther('35'), 1n, { nonce: takeNonce(), gasPrice }), 'AETHR Buy 35 tTSLAon');

    deployment.seededLaunches.push({ name: 'Aether Robotics', symbol: 'AETHR', quote: 'tTSLAon', launcher: launcherAddr, token: tokenAddr, pool: poolAddr, vault: vaultAddr, status: 'LIVE_V2' });
    saveManifest(deployment);
  }

  // Launch #3: HLC / tNVDAon (1-CLICK INSTANT LIVE V2 Stock Pair!)
  {
    const nvda = quoteInstances.tNVDAon;
    const targetRaise = ethers.parseEther('160');
    const cfg = {
      name: 'Helios Compute',
      symbol: 'HLC',
      meta: JSON.stringify({
        tagline: 'Decentralized GPU Inference Network — Instant 80% V2 Pool Paired With Ondo NVDAon',
        category: 'DePIN / Stock Pair',
        accent: '#48dfa8',
        image: '/tokens/hlc.png',
      }),
      salt: makeLaunchSalt('hlc-v13'),
      quoteToken: await nvda.getAddress(),
      targetRaise,
      saleDuration: 7 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: interactiveVaultFactoryAddr,
      platformTreasury: deployer.address,
    };
    await waitTx(nvda.approve(portalAddr, targetRaise, { nonce: takeNonce(), gasPrice }), 'Approve 160 tNVDAon for Instant Launch');
    const notes = [0, 1, 2, 3].map(() => makeRandomGhostNote());
    const rcptLaunch = await waitTx(
      portal.instantLaunchCoin(
        interactiveLauncherFactoryAddr,
        encodeLaunchConfig(cfg),
        notes.map((n) => n.commitment),
        [0, 1, 2, 3].map(() => ethers.parseEther('40')),
        { value: saltFee, nonce: takeNonce(), gasPrice }
      ),
      '1-Click Instant Launch #3 HLC (tNVDAon -> 80% V2 Pool)'
    );
    const launcherAddr = extractLauncherFromReceipt(portal, rcptLaunch);
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', launcherAddr);

    const tokenAddr = await launcher.token();
    const poolAddr = await launcher.pool();
    const vaultAddr = await launcher.vault();
    creationTxHashes[tokenAddr] = rcptLaunch.hash;
    creationTxHashes[poolAddr] = rcptLaunch.hash;
    const pool = await ethers.getContractAt('PoodfunV2AmmPool', poolAddr);
    const stealthAddr = ethers.Wallet.createRandom().address;

    await waitTx(nvda.approve(poolAddr, ethers.parseEther('90'), { nonce: takeNonce(), gasPrice }), 'Approve tNVDAon for swaps');
    await waitTx(pool.swapBuyTo(ethers.parseEther('35'), 1n, stealthAddr, { nonce: takeNonce(), gasPrice }), 'HLC Shielded Buy 35 tNVDAon');
    await waitTx(pool.swapBuy(ethers.parseEther('50'), 1n, { nonce: takeNonce(), gasPrice }), 'HLC Buy 50 tNVDAon');

    deployment.seededLaunches.push({ name: 'Helios Compute', symbol: 'HLC', quote: 'tNVDAon', launcher: launcherAddr, token: tokenAddr, pool: poolAddr, vault: vaultAddr, status: 'LIVE_V2' });
    saveManifest(deployment);
  }

  // Launch #4: KSTL / tUSD1 (OPTIONAL FAST GHOST SEED POOL — 60% Filled, Ready for 1-Click Fill & Graduate Demo!)
  {
    const usd1 = quoteInstances.tUSD1;
    const targetRaise = ethers.parseEther('2500');
    const cfg = {
      name: 'Kestrel AI',
      symbol: 'KSTL',
      meta: JSON.stringify({
        tagline: 'Autonomous On-Chain Research Agents — Fast Ghost Seed Pool Paired With World Liberty USD1',
        category: 'AI Agents / USD1',
        accent: '#60A5FA',
        image: '/tokens/kstl.png',
      }),
      salt: makeLaunchSalt('kstl-v13'),
      quoteToken: await usd1.getAddress(),
      targetRaise,
      saleDuration: 14 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: interactiveVaultFactoryAddr,
      platformTreasury: deployer.address,
    };
    const rcptCreate = await waitTx(
      portal.newLauncher(interactiveLauncherFactoryAddr, encodeLaunchConfig(cfg), { value: saltFee, nonce: takeNonce(), gasPrice }),
      'Create Launch #4 KSTL (tUSD1 Optional Ghost Seed)'
    );
    const launcherAddr = extractLauncherFromReceipt(portal, rcptCreate);
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', launcherAddr);

    await waitTx(usd1.approve(launcherAddr, ethers.parseEther('1500'), { nonce: takeNonce(), gasPrice }), 'Approve 1500 tUSD1');
    const notes = [0, 1, 2].map(() => makeRandomGhostNote());
    await waitTx(
      launcher.contributeShielded(
        notes.map((n) => n.commitment),
        [0, 1, 2].map(() => ethers.parseEther('500')),
        { nonce: takeNonce(), gasPrice }
      ),
      'Seed 60% Ghost Seed Pool (3 x 500 tUSD1 Ghost Notes)'
    );

    deployment.seededLaunches.push({ name: 'Kestrel AI', symbol: 'KSTL', quote: 'tUSD1', launcher: launcherAddr, status: 'FUNDRAISING' });
    saveManifest(deployment);
  }

  const endBal = await ethers.provider.getBalance(deployer.address);
  console.log('\n=== Deployment Complete! ===');
  console.log(`Remaining balance: ${ethers.formatEther(endBal)} tBNB (spent ${ethers.formatEther(bal - endBal)} tBNB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
