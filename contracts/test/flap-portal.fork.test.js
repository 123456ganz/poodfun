const { expect } = require('chai');
const { ethers, network } = require('hardhat');
const path = require('path');
const crypto = require('crypto');
const snarkjs = require('snarkjs');
const { buildPoseidon } = require('circomlibjs');
const bscTestnetDeployment = require('../deployments/bscTestnet.json');

const FORK_CHAIN = (process.env.FORK_CHAIN || '').toLowerCase();
const IS_FORK = FORK_CHAIN === 'bsc' || FORK_CHAIN === 'bsctest';

const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const ZERO_VALUE = BigInt(ethers.keccak256(ethers.toUtf8Bytes('poodfun.zk.shielded.v3.zero'))) % SNARK_FIELD;
const TREE_DEPTH = 16;
const WASM_PATH = path.resolve(__dirname, '../../web/public/zk/shielded_claim.wasm');
const ZKEY_PATH = path.resolve(__dirname, '../../web/public/zk/shielded_claim_final.zkey');

// Official Flap Pool Launch canonical addresses (identical to FlapPoolLaunchVaultExample/test/ForkAddresses.sol)
const FLAP_ADDRS = {
  bsc: {
    name: 'BNB Smart Chain Mainnet',
    chainId: 56n,
    portal: '0x000042108465206185A077Edc3F3fd2b49060000',
    proxyAdmin: '0x0000Ed588dfc01749C20bA69b5f8c77d706E0000',
    guardian: '0x9e27098dcD8844bcc6287a557E0b4D09C86B8a4b',
    tokenDockRouter: '0x000048E888aBf09f690a952E1b386b2D031a0000',
    tokenImpl: '0x7777c57ff7dc441c1715b2e36fa581c48B782222',
    wbnb: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    v2Router: '0x10ED43C718714eb63d5aA57B78B54704E256024E',
    usdt: '0x55d398326f99059fF775485246999027B3197955',
    ondoStocks: [
      { symbol: 'TSLAon', address: '0x2494b603319d4d9f9715c9f4496d9e0364b59d93' },
      { symbol: 'NVDAon', address: '0xa9ee28c80f960b889dfbd1902055218cba016f75' },
      { symbol: 'AAPLon', address: '0x390a684ef9cade28a7ad0dfa61ab1eb3842618c4' },
    ],
    // Must meet Flap Portal mainnet V2 liquidity floor
    targetRaiseBnb: ethers.parseEther('25'),
    useDeployedCanonicalFactories: false,
  },
  bsctest: {
    name: 'BNB Smart Chain Testnet',
    chainId: 97n,
    portal: '0x000042108465206185A077Edc3F3fd2b49060000',
    proxyAdmin: '0x0000Ed588dfc01749C20bA69b5f8c77d706E0000',
    guardian: '0x00004d58290854c5E9880F4b5B1993c6Ad8b0000',
    tokenDockRouter: '0x000048E888aBf09f690a952E1b386b2D031a0000',
    tokenImpl: '0x7777c57ff7dc441c1715b2e36fa581c48B782222',
    wbnb: '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd',
    v2Router: '0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3',
    usdt: bscTestnetDeployment.quoteTokens.tUSDT.address,
    ondoStocks: [
      { symbol: 'tTSLAon', address: bscTestnetDeployment.quoteTokens.tTSLAon.address },
      { symbol: 'tNVDAon', address: bscTestnetDeployment.quoteTokens.tNVDAon.address },
      { symbol: 'tAAPLon', address: bscTestnetDeployment.quoteTokens.tAAPLon.address },
    ],
    targetRaiseBnb: ethers.parseEther('25'),
    useDeployedCanonicalFactories: true,
  },
};

const PORTAL_ABI = [
  'function version() view returns (string)',
  'function SALT_LOCK_FEE() view returns (uint256)',
  'function featureFlags() view returns (uint256)',
  'function setCreationPaused(bool paused)',
  'function setVaultFactoryMultiplier(address factory, uint16 newMultiplier, bool enabled)',
  'function setLauncherFactoryMultiplier(address factory, uint16 newMultiplier, bool enabled)',
  'function launcherFactoryMultiplier(address factory) view returns (bool enabled, uint16 multiplierBps)',
  'function newLauncher(address launcherFactory, bytes data) payable returns (address launcher)',
  'function getLauncher(address launcher) view returns (tuple(address launcherFactory))',
  'function getLaunchVault(address token) view returns (address vault, address vaultFactory)',
  'event FlapNewLauncherCreated(address launcher, address launcherFactory, address creator, string description)',
];

const PROXY_ADMIN_ABI = ['function owner() view returns (address)'];
const TOKEN_DOCK_ABI = ['function balanceOf(address token, address owner) view returns (uint256)'];
const V2_ROUTER_ABI = [
  'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
  'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
];
const TAX_TOKEN_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function taxProcessor() view returns (address)',
];
const TAX_PROCESSOR_ABI = [
  'function dispatch()',
  'function feeQuoteBalance() view returns (uint256)',
  'function marketQuoteBalance() view returns (uint256)',
  'function pendingDividendQuoteTokenBalance() view returns (uint256)',
  'function lpQuoteBalance() view returns (uint256)',
];

/**
 * Predicts EIP-1167 minimal proxy address matching ClonesUpgradeable.predictDeterministicAddress(impl, salt, deployer)
 * and mines a salt whose predicted Flap TaxTokenV2 address ends in 0x7777 (required by live Flap Portal).
 */
function mineFlapVanitySalt(tokenImpl, portalAddr, seedHex) {
  const implClean = tokenImpl.toLowerCase().replace(/^0x/, '');
  const initCode = `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${implClean}5af43d82803e903d91602b57fd5bf3`;
  const initCodeHash = ethers.keccak256(initCode);
  const seed = ethers.zeroPadValue(seedHex, 32);

  for (let i = 1n; i < 2_000_000n; i++) {
    const salt = ethers.keccak256(ethers.solidityPacked(['bytes32', 'uint256'], [seed, i]));
    const predicted = ethers.getCreate2Address(portalAddr, salt, initCodeHash);
    if (predicted.toLowerCase().endsWith('7777')) {
      return { salt, predicted };
    }
  }
  throw new Error('Could not mine 0x7777 vanity salt within 2,000,000 attempts');
}

function makeGhostNote() {
  const wallet = ethers.Wallet.createRandom();
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const commitment = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(['address', 'bytes32'], [wallet.address, salt])
  );
  return { wallet, salt, commitment };
}

async function signStealthClaim(note, vaultAddr, chainId, noteId, nonce, recipient, maxRelayerFeeBps, deadline) {
  const domain = {
    name: 'PoodfunGhostVault',
    version: '3',
    chainId,
    verifyingContract: vaultAddr,
  };
  const types = {
    PoodfunClaim: [
      { name: 'noteId', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'recipient', type: 'address' },
      { name: 'maxRelayerFeeBps', type: 'uint16' },
      { name: 'deadline', type: 'uint256' },
    ],
  };
  return note.wallet.signTypedData(domain, types, {
    noteId,
    nonce,
    recipient,
    maxRelayerFeeBps,
    deadline,
  });
}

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

async function generateGroth16Proof({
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
    root,
    nullifierHash,
    changeCommitment,
    changeAmount,
  };
}

async function fundAccount(address, bnbEther) {
  await network.provider.send('hardhat_setBalance', [
    address,
    ethers.toBeHex(ethers.parseEther(bnbEther)),
  ]);
}

async function impersonateWithEth(address, bnbEther = '5') {
  await network.provider.send('hardhat_impersonateAccount', [address]);
  await fundAccount(address, bnbEther);
  return ethers.getSigner(address);
}

const suite = IS_FORK ? describe : describe.skip;

suite(`Live Flap Pool Launch Portal Fork Verification (${IS_FORK ? FLAP_ADDRS[FORK_CHAIN].name : 'skipped'})`, function () {
  const cfg = IS_FORK ? FLAP_ADDRS[FORK_CHAIN] : FLAP_ADDRS.bsc;

  let portal;
  let adminSigner;
  let guardianSigner;
  let creator;
  let trader;
  let relayer;
  let platformTreasury;

  let zkPool;
  let vaultFactory;
  let launcherFactory;
  let launcher;
  let launchedToken;
  let launchedPool;
  let launchedVault;
  let creatorNotes;
  let saltLockFee;
  let minedSalt;
  let predictedToken;

  before(async function () {
    poseidon = await buildPoseidon();
    F = poseidon.F;

    const net = await ethers.provider.getNetwork();
    expect(net.chainId).to.equal(cfg.chainId, 'Fork chainId mismatch');

    // Clean code-free test accounts (matching official Flap ForkBase.sol to avoid testnet tester-role or EIP-7702 collisions)
    creator = await impersonateWithEth('0x00000000000000000000000000000000C0DE0001', '200');
    trader = await impersonateWithEth('0x00000000000000000000000000000000C0DE0002', '200');
    relayer = await impersonateWithEth('0x00000000000000000000000000000000C0DE0003', '20');
    platformTreasury = await impersonateWithEth('0x00000000000000000000000000000000C0DE0004', '5');

    portal = new ethers.Contract(cfg.portal, PORTAL_ABI, ethers.provider);
    const proxyAdmin = new ethers.Contract(cfg.proxyAdmin, PROXY_ADMIN_ABI, ethers.provider);
    const adminAddr = await proxyAdmin.owner();
    expect(adminAddr).to.not.equal(ethers.ZeroAddress);

    adminSigner = await impersonateWithEth(adminAddr, '10');
    guardianSigner = await impersonateWithEth(cfg.guardian, '10');
    saltLockFee = await portal.SALT_LOCK_FEE();

    // Pause Portal creation first (identical to Flap ForkBase.sol) so enabling our factories proves genuine pause bypass
    await portal.connect(adminSigner).setCreationPaused(true);
    expect((await portal.featureFlags()) & 1n).to.equal(1n);

    if (cfg.useDeployedCanonicalFactories) {
      // On BSC Testnet fork, exercise our ALREADY-DEPLOYED 30/30 Sourcify-verified canonical contracts live!
      zkPool = await ethers.getContractAt('PoodfunZkShieldedPool', bscTestnetDeployment.zkPrivacy.PoodfunZkShieldedPool);
      vaultFactory = await ethers.getContractAt(
        'PoodfunGhostVaultFactory',
        bscTestnetDeployment.canonicalFlapFactories.PoodfunGhostVaultFactory
      );
      launcherFactory = await ethers.getContractAt(
        'PoodfunGhostLauncherFactory',
        bscTestnetDeployment.canonicalFlapFactories.PoodfunGhostLauncherFactory
      );
    } else {
      // On BSC Mainnet fork, deploy fresh canonical Poodfun v3.1.0 factories targeting the real Mainnet Portal & Guardian
      const PoseidonT3 = await ethers.getContractFactory('PoodfunPoseidonT3', creator);
      const poseidonT3 = await PoseidonT3.deploy();
      await poseidonT3.waitForDeployment();

      const Verifier = await ethers.getContractFactory('Groth16ShieldedClaimVerifier', creator);
      const verifier = await Verifier.deploy();
      await verifier.waitForDeployment();

      const ZkPool = await ethers.getContractFactory('PoodfunZkShieldedPool', creator);
      zkPool = await ZkPool.deploy(await poseidonT3.getAddress(), await verifier.getAddress());
      await zkPool.waitForDeployment();

      // Predict launcherFactory address so VaultFactory & LauncherFactory cross-bind cleanly (identical to deploy script)
      const deployerNonce = await ethers.provider.getTransactionCount(creator.address);
      const predictedLauncherFactory = ethers.getCreateAddress({ from: creator.address, nonce: deployerNonce + 1 });

      const VaultFactory = await ethers.getContractFactory('PoodfunGhostVaultFactory');
      // Pass address(0) overrides so LaunchVaultAddresses.hub()/guardian()/tokenDockRouter() resolve live on Mainnet (56)!
      vaultFactory = await VaultFactory.connect(creator).deploy(
        predictedLauncherFactory,
        ethers.ZeroAddress,
        ethers.ZeroAddress,
        ethers.ZeroAddress,
        await zkPool.getAddress()
      );
      await vaultFactory.waitForDeployment();

      const LauncherFactory = await ethers.getContractFactory('PoodfunGhostLauncherFactory');
      launcherFactory = await LauncherFactory.connect(creator).deploy(
        cfg.portal,
        cfg.guardian,
        await vaultFactory.getAddress()
      );
      await launcherFactory.waitForDeployment();
      expect(await launcherFactory.getAddress()).to.equal(predictedLauncherFactory);

      await zkPool.connect(creator).setFactoryAuthorized(await vaultFactory.getAddress(), true);
    }
  });

  it('1. Verifies live Flap Portal (0x00004210...), rejects unopened factory while paused, and enables lf-v1 & pl-v1 factories via ProxyAdmin owner', async function () {
    const portalVer = await portal.version();
    expect(portalVer).to.match(/^v\d+\.\d+\.\d+/);
    expect(await ethers.provider.getCode(cfg.tokenDockRouter)).to.not.equal('0x');

    // Verify Native BNB + USDT + Ondo Tokenized RWA Stock pairs on-chain via VaultFactory.isQuoteTokenSupported()
    expect(await vaultFactory.isQuoteTokenSupported(ethers.ZeroAddress)).to.equal(true);
    expect(await vaultFactory.isQuoteTokenSupported(cfg.usdt)).to.equal(true);
    for (const s of cfg.ondoStocks) {
      expect(await vaultFactory.isQuoteTokenSupported(s.address)).to.equal(
        true,
        `${s.symbol} (${s.address}) should be supported`
      );
    }

    // Verify lf-v1 & pl-v1 IVaultSchemas self-describing metadata
    const lSchema = await launcherFactory.launcherDataSchema();
    const vSchema = await vaultFactory.vaultDataSchema();
    const policies = await vaultFactory.tokenCreationPolicies();
    expect(lSchema.fields.length).to.equal(11);
    expect(vSchema.fields.length).to.equal(4);
    expect(policies.length).to.equal(3);

    // Ensure both factories start disabled on the fork before testing Portal gate & opening them
    await portal.connect(adminSigner).setLauncherFactoryMultiplier(await launcherFactory.getAddress(), 0, false);
    await portal.connect(adminSigner).setVaultFactoryMultiplier(await vaultFactory.getAddress(), 0, false);
    const [initEnabled] = await portal.launcherFactoryMultiplier(await launcherFactory.getAddress());
    expect(initEnabled).to.equal(false);

    if (cfg.chainId === 56n) {
      // On live BSC Mainnet Portal (v1.3.1), an unopened LauncherFactory MUST be rejected while paused
      const probeSalt = mineFlapVanitySalt(
        cfg.tokenImpl,
        cfg.portal,
        ethers.keccak256(ethers.toUtf8Bytes(`poodfun-probe-${FORK_CHAIN}`))
      ).salt;

      const probeData = ethers.AbiCoder.defaultAbiCoder().encode(
        ['tuple(string name,string symbol,string meta,bytes32 salt,address quoteToken,uint256 targetRaise,uint256 saleDuration,uint256 vestingDuration,uint256 epochDuration,address vaultFactory,address platformTreasury)'],
        [
          {
            name: 'Poodfun Gate Probe',
            symbol: 'PFGP',
            meta: '{}',
            salt: probeSalt,
            quoteToken: ethers.ZeroAddress,
            targetRaise: cfg.targetRaiseBnb,
            saleDuration: 7 * 86400,
            vestingDuration: 7 * 86400,
            epochDuration: 86400,
            vaultFactory: await vaultFactory.getAddress(),
            platformTreasury: platformTreasury.address,
          },
        ]
      );

      await expect(
        portal.connect(creator).newLauncher(await launcherFactory.getAddress(), probeData, { value: saltLockFee })
      ).to.be.reverted;
    }

    // Mine a dedicated 0x7777 salt for the real launch in Test 2 & Test 3
    const mined = mineFlapVanitySalt(
      cfg.tokenImpl,
      cfg.portal,
      ethers.keccak256(ethers.toUtf8Bytes(`poodfun-fork-${FORK_CHAIN}`))
    );
    minedSalt = mined.salt;
    predictedToken = mined.predicted;

    // Real Flap Portal admin opens both VaultFactory (pl-v1) and LauncherFactory (lf-v1)
    await portal.connect(adminSigner).setVaultFactoryMultiplier(await vaultFactory.getAddress(), 10000, true);
    await portal.connect(adminSigner).setLauncherFactoryMultiplier(await launcherFactory.getAddress(), 10000, true);

    const [enabled, mult] = await portal.launcherFactoryMultiplier(await launcherFactory.getAddress());
    expect(enabled).to.equal(true);
    expect(mult).to.equal(10000n);
  });

  it('2. Creates PoodfunGhostLauncher through live Portal.newLauncher(), verifies FlapNewLauncherCreated v1 JSON & lockSalt()', async function () {
    const launchData = ethers.AbiCoder.defaultAbiCoder().encode(
      ['tuple(string name,string symbol,string meta,bytes32 salt,address quoteToken,uint256 targetRaise,uint256 saleDuration,uint256 vestingDuration,uint256 epochDuration,address vaultFactory,address platformTreasury)'],
      [
        {
          name: 'Poodfun Fork Proof',
          symbol: 'PFK',
          meta: JSON.stringify({ tagline: 'Live Flap Portal Fork Test', category: 'Privacy', accent: '#52e3be' }),
          salt: minedSalt,
          quoteToken: ethers.ZeroAddress,
          targetRaise: cfg.targetRaiseBnb,
          saleDuration: 7 * 86400,
          vestingDuration: 7 * 86400,
          epochDuration: 86400,
          vaultFactory: await vaultFactory.getAddress(),
          platformTreasury: platformTreasury.address,
        },
      ]
    );

    const tx = await portal
      .connect(creator)
      .newLauncher(await launcherFactory.getAddress(), launchData, { value: saltLockFee });
    const rcpt = await tx.wait();

    let launcherAddr = null;
    let eventDesc = null;
    for (const log of rcpt.logs) {
      if (log.address.toLowerCase() !== cfg.portal.toLowerCase()) continue;
      try {
        const parsed = portal.interface.parseLog(log);
        if (parsed && parsed.name === 'FlapNewLauncherCreated') {
          launcherAddr = parsed.args.launcher;
          eventDesc = parsed.args.description;
          break;
        }
      } catch {
        // ignore other Portal logs
      }
    }

    expect(launcherAddr).to.not.equal(null);
    launcher = await ethers.getContractAt('PoodfunGhostLauncher', launcherAddr);

    // Portal officially records our launcher & its factory
    const record = await portal.getLauncher(launcherAddr);
    expect(record.launcherFactory.toLowerCase()).to.equal((await launcherFactory.getAddress()).toLowerCase());

    // Launcher description() v1 JSON matches exact event payload emitted by live Flap Portal
    const desc = await launcher.description();
    expect(eventDesc).to.equal(desc);
    const parsedJson = JSON.parse(desc);
    expect(parsedJson.v).to.equal(1);
    expect(parsedJson.name).to.equal('Poodfun Fork Proof');
    expect(parsedJson.symbol).to.equal('PFK');
    expect(parsedJson.poolTokenRatio).to.equal('800000000000000000');
  });

  it('3. Executes contributeShielded() -> live Portal.launchTaxTokenV2(): deploys 0x7777 TaxToken, 800M V2 Pool (LP burned) & 200M in real Flap TokenDockRouter', async function () {
    const note0 = makeGhostNote();
    const note1 = makeGhostNote();
    creatorNotes = [note0, note1];

    const halfRaise = cfg.targetRaiseBnb / 2n;
    const tx = await launcher
      .connect(creator)
      .contributeShielded([note0.commitment, note1.commitment], [halfRaise, cfg.targetRaiseBnb - halfRaise], {
        value: cfg.targetRaiseBnb,
      });
    await tx.wait();

    expect(await launcher.launched()).to.equal(true);
    launchedToken = await launcher.token();
    launchedPool = await launcher.pool();
    launchedVault = await launcher.vault();

    // Confirm exact deterministic 0x7777 TaxToken address deployed by live Flap Portal
    expect(launchedToken.toLowerCase()).to.equal(predictedToken.toLowerCase());
    expect(launchedToken.toLowerCase().endsWith('7777')).to.equal(true);
    expect(launchedPool).to.not.equal(ethers.ZeroAddress);

    // Portal.getLaunchVault() confirms official provenance of our PoodfunGhostVault
    const [portalVault, portalVF] = await portal.getLaunchVault(launchedToken);
    expect(portalVault.toLowerCase()).to.equal(launchedVault.toLowerCase());
    expect(portalVF.toLowerCase()).to.equal((await vaultFactory.getAddress()).toLowerCase());

    // 800M (80%) entered the REAL PancakeSwap V2 Pair and 200M (20%) entered the REAL Flap TokenDockRouter!
    const tokenCtr = new ethers.Contract(launchedToken, TAX_TOKEN_ABI, ethers.provider);
    const dockCtr = new ethers.Contract(cfg.tokenDockRouter, TOKEN_DOCK_ABI, ethers.provider);
    const poolBal = await tokenCtr.balanceOf(launchedPool);
    const dockBal = await dockCtr.balanceOf(launchedToken, launchedVault);
    expect(poolBal).to.equal(ethers.parseEther('800000000'));
    expect(dockBal).to.equal(ethers.parseEther('200000000'));

    // Verify PoodfunGhostVault self-describing Flap pl-v1 UI schema & ZK pool registration
    const vaultCtr = await ethers.getContractAt('PoodfunGhostVault', launchedVault);
    const uiSchema = await vaultCtr.vaultUISchema();
    expect(uiSchema.methods.length).to.be.greaterThanOrEqual(4);
    expect(await vaultCtr.description()).to.include('PoodfunGhostVault v3.1.0');
    expect(await zkPool.authorizedToken(launchedToken)).to.equal(true);
    expect(await zkPool.authorizedVault(launchedVault)).to.equal(true);
  });

  it('4. Trades on real PancakeSwap V2, dispatches live Flap TaxProcessor BNB into PoodfunGhostVault, and executes gasless EIP-712 Stealth Claim to Fresh Wallet B', async function () {
    const router = new ethers.Contract(cfg.v2Router, V2_ROUTER_ABI, trader);
    const tokenCtr = new ethers.Contract(launchedToken, TAX_TOKEN_ABI, trader);
    const vaultCtr = await ethers.getContractAt('PoodfunGhostVault', launchedVault);
    const dockCtr = new ethers.Contract(cfg.tokenDockRouter, TOKEN_DOCK_ABI, ethers.provider);

    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    // Execute live buys & sells on REAL PancakeSwap V2 to generate real 2.0% Flap tax
    await (
      await router.swapExactETHForTokensSupportingFeeOnTransferTokens(
        0,
        [cfg.wbnb, launchedToken],
        trader.address,
        deadline,
        { value: ethers.parseEther('8') }
      )
    ).wait();

    const traderTokens = await tokenCtr.balanceOf(trader.address);
    expect(traderTokens).to.be.greaterThan(0n);

    // Sell 35% back so Flap TaxToken liquidates accumulated tax tokens into BNB inside TaxProcessor
    const sellAmt = (traderTokens * 35n) / 100n;
    await (await tokenCtr.approve(cfg.v2Router, sellAmt)).wait();
    await (
      await router.swapExactTokensForETHSupportingFeeOnTransferTokens(
        sellAmt,
        0,
        [launchedToken, cfg.wbnb],
        trader.address,
        deadline
      )
    ).wait();

    // Dispatch live Flap TaxProcessor -> pushes 85% of quote tax straight to PoodfunGhostVault!
    const procAddr = await tokenCtr.taxProcessor();
    expect(procAddr).to.not.equal(ethers.ZeroAddress);
    const proc = new ethers.Contract(procAddr, TAX_PROCESSOR_ABI, trader);
    await (await proc.dispatch()).wait();

    // Sync Vault & assert real BNB arrived from Flap TaxProcessor
    await (await vaultCtr.sync()).wait();
    const totalRev = await vaultCtr.totalRevenue();
    expect(totalRev).to.be.greaterThan(0n, 'PoodfunGhostVault should receive live BNB tax from Flap TaxProcessor');
    expect(await vaultCtr.creatorRevenueAccrued()).to.be.greaterThan(0n);
    expect(await vaultCtr.platformRevenueAccrued()).to.be.greaterThan(0n);

    // Advance 1 day so Creator vesting unlocks smoothly while staying guarded <= 2.00%/24h of real V2 pool reserves
    await network.provider.send('evm_increaseTime', [86400]);
    await network.provider.send('evm_mine');

    const [claimableQ, rawVestedT, guardedT] = await vaultCtr.previewNoteClaimable(0);
    expect(claimableQ).to.be.greaterThan(0n);
    expect(guardedT).to.be.greaterThan(0n);
    expect(guardedT).to.be.lessThanOrEqual(rawVestedT);

    // Brand-new zero-history Fresh Wallet B claims Creator BNB revenue + TokenDock tokens via independent relayer!
    const freshWalletB = ethers.Wallet.createRandom();
    const stateBefore = await vaultCtr.getNoteState(0);
    const blockTs = BigInt((await ethers.provider.getBlock('latest')).timestamp);
    const sigDeadline = blockTs + 3600n;
    const sig = await signStealthClaim(
      creatorNotes[0],
      launchedVault,
      cfg.chainId,
      0n,
      stateBefore.nonce,
      freshWalletB.address,
      50, // 0.5% relayer fee
      sigDeadline
    );

    const bnbBefore = await ethers.provider.getBalance(freshWalletB.address);
    const dockBefore = await dockCtr.balanceOf(launchedToken, launchedVault);
    await (
      await vaultCtr
        .connect(relayer)
        .claimNoteGradual(0, creatorNotes[0].salt, freshWalletB.address, 50, sigDeadline, sig)
    ).wait();

    const bnbAfter = await ethers.provider.getBalance(freshWalletB.address);
    const tokAfter = await tokenCtr.balanceOf(freshWalletB.address);
    const dockAfter = await dockCtr.balanceOf(launchedToken, launchedVault);

    expect(bnbAfter - bnbBefore).to.be.greaterThan(0n, 'Fresh Wallet B should receive live BNB creator revenue');
    expect(tokAfter).to.be.greaterThan(0n, 'Fresh Wallet B should receive vested tokens from real Flap TokenDockRouter');
    expect(dockBefore - dockAfter).to.be.greaterThan(0n, 'Real Flap TokenDockRouter balance must decrease cleanly');

    // Platform treasury 10% claim works cleanly
    const platBefore = await ethers.provider.getBalance(platformTreasury.address);
    await (await vaultCtr.connect(platformTreasury).claimPlatform()).wait();
    expect(await ethers.provider.getBalance(platformTreasury.address)).to.be.greaterThan(platBefore);
  });

  it('5. Executes real Depth-16 Groth16 ZK-SNARK shielded deposit & independent-relayer 50% partial withdrawal on the live Flap 0x7777 TaxToken', async function () {
    const tokenCtr = new ethers.Contract(launchedToken, TAX_TOKEN_ABI, trader);
    const zkPoolAddr = await zkPool.getAddress();

    // Trader shields 1,000,000 whole tokens into PoodfunZkShieldedPool (real Flap 0x7777 token!)
    const shieldAmt = ethers.parseEther('1000000');
    expect(await tokenCtr.balanceOf(trader.address)).to.be.greaterThanOrEqual(shieldAmt);

    await (await tokenCtr.approve(zkPoolAddr, shieldAmt)).wait();

    const secret = randomField();
    const nullifier = randomField();
    const secretHash = pHash(secret, nullifier);

    const leavesBefore = Number(await zkPool.leafCount());
    const shieldTx = await zkPool.connect(trader).shieldTokens(launchedToken, secretHash, shieldAmt);
    const shieldRcpt = await shieldTx.wait();
    const leavesAfter = Number(await zkPool.leafCount());
    expect(leavesAfter).to.equal(leavesBefore + 1);

    let leafIndex = leavesBefore;
    let noteAmount = 0n;
    for (const log of shieldRcpt.logs) {
      if (log.address.toLowerCase() !== zkPoolAddr.toLowerCase()) continue;
      try {
        const dec = zkPool.interface.parseLog(log);
        if (dec && dec.name === 'TokensShielded') {
          leafIndex = Number(dec.args.leafIndex);
          noteAmount = dec.args.amount;
          break;
        }
      } catch {
        // ignore other logs
      }
    }
    expect(noteAmount).to.be.greaterThan(0n);

    // Fetch all on-chain Merkle leaves and build real BN254 Groth16 proof in JS
    const allLeaves = await zkPool.getLeaves(0, leavesAfter);
    const withdrawAmount = (noteAmount / 2n / ethers.parseEther('1')) * ethers.parseEther('1');
    expect(withdrawAmount).to.be.greaterThan(0n);

    const changeSecret = randomField();
    const changeNullifier = randomField();
    const freshWalletB = ethers.Wallet.createRandom();
    const domain = computeDomain(cfg.chainId, zkPoolAddr, launchedToken, 1n);

    const zkProof = await generateGroth16Proof({
      leaves: allLeaves,
      leafIndex,
      secret,
      nullifier,
      noteAmount,
      domain,
      withdrawAmount,
      changeSecret,
      changeNullifier,
      recipient: freshWalletB.address,
      relayer: relayer.address,
      relayerFeeBps: 50, // 0.5% independent relayer fee
    });

    // Independent relayer submits Groth16 proof on-chain -> zero Wallet A link!
    await (
      await zkPool
        .connect(relayer)
        .claimShieldedTokens(
          zkProof.pA,
          zkProof.pB,
          zkProof.pC,
          zkProof.root,
          zkProof.nullifierHash,
          launchedToken,
          withdrawAmount,
          zkProof.changeCommitment,
          freshWalletB.address,
          relayer.address,
          50
        )
    ).wait();

    expect(await zkPool.nullifierUsed(zkProof.nullifierHash)).to.equal(true);
    expect(await tokenCtr.balanceOf(freshWalletB.address)).to.be.greaterThan(0n);
    // Change commitment was inserted as the next Merkle leaf
    expect(Number(await zkPool.leafCount())).to.equal(leavesAfter + 1);
  });

  it('6. Enforces exclusive live Flap Guardian beacon-upgrade authority on both LauncherFactory & VaultFactory', async function () {
    const NewVaultImpl = await ethers.getContractFactory('PoodfunGhostVault');
    const newVaultImpl = await NewVaultImpl.deploy();
    await newVaultImpl.waitForDeployment();

    // Non-guardian MUST revert
    await expect(
      vaultFactory.connect(creator).upgradeVaultImplementation(await newVaultImpl.getAddress())
    ).to.be.reverted;
    await expect(
      launcherFactory.connect(creator).upgradeVaultImplementation(await newVaultImpl.getAddress())
    ).to.be.reverted;

    // Live Flap Guardian (0x9e27098d... on Mainnet / 0x00004d58... on Testnet) succeeds cleanly
    await (await vaultFactory.connect(guardianSigner).upgradeVaultImplementation(await newVaultImpl.getAddress())).wait();
    expect((await vaultFactory.beaconImplementation()).toLowerCase()).to.equal(
      (await newVaultImpl.getAddress()).toLowerCase()
    );
  });
});
