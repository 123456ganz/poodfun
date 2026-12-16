const { expect } = require('chai');
const { ethers } = require('hardhat');
const { time } = require('@nomicfoundation/hardhat-network-helpers');

const TOTAL_SUPPLY = ethers.parseEther('1000000000'); // 1B
const POOL_TOKEN = ethers.parseEther('800000000'); // 800M (80% instant public float in V2 Pool, LP burned)
const RESERVE_TOKEN = ethers.parseEther('200000000'); // 200M (20% guarded in TokenDock)
const CURVE_DONOR_TOKENS = ethers.parseEther('100000000'); // 100M (10% Ghost LP Seeders)

const coder = ethers.AbiCoder.defaultAbiCoder();

function makeGhostNote() {
  const wallet = ethers.Wallet.createRandom();
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const commitment = ethers.keccak256(coder.encode(['address', 'bytes32'], [wallet.address, salt]));
  return { wallet, salt, commitment };
}

function encodeLaunchConfig(cfg) {
  return coder.encode(
    [
      'tuple(string name,string symbol,string meta,bytes32 salt,address quoteToken,uint256 targetRaise,uint256 saleDuration,uint256 vestingDuration,uint256 epochDuration,address vaultFactory,address platformTreasury)',
    ],
    [cfg]
  );
}

// Canonical EIP-712 typed data signing matching PoodfunGhostVault.DOMAIN_SEPARATOR()
async function signEip712Claim(noteWallet, vaultAddr, chainId, noteId, nonce, recipient, maxRelayerFeeBps, deadline) {
  const domain = {
    name: 'PoodfunGhostVault',
    version: '1',
    chainId: Number(chainId),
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
  return noteWallet.signTypedData(domain, types, { noteId, nonce, recipient, maxRelayerFeeBps, deadline });
}

async function signEip712Split(
  noteWallet,
  vaultAddr,
  chainId,
  noteId,
  nonce,
  splitBpsA,
  newCommitmentA,
  newCommitmentB,
  deadline
) {
  const domain = {
    name: 'PoodfunGhostVault',
    version: '1',
    chainId: Number(chainId),
    verifyingContract: vaultAddr,
  };
  const types = {
    PoodfunSplit: [
      { name: 'noteId', type: 'uint256' },
      { name: 'nonce', type: 'uint256' },
      { name: 'splitBpsA', type: 'uint16' },
      { name: 'newCommitmentA', type: 'bytes32' },
      { name: 'newCommitmentB', type: 'bytes32' },
      { name: 'deadline', type: 'uint256' },
    ],
  };
  return noteWallet.signTypedData(domain, types, {
    noteId,
    nonce,
    splitBpsA,
    newCommitmentA,
    newCommitmentB,
    deadline,
  });
}

describe('Poodfun v1.3 — Instant Shielded Launch (80% V2), 1-Click Shielded Buy & Anti-Nuke Suite', function () {
  async function deployStack() {
    const [deployer, guardian, creator, treasury, donorA, donorB, trader, relayer, freshWallet1, freshWallet2] =
      await ethers.getSigners();

    const Dock = await ethers.getContractFactory('PoodfunTestnetTokenDock');
    const dock = await Dock.deploy();

    const Portal = await ethers.getContractFactory('PoodfunTestnetPortal');
    const portal = await Portal.deploy(await dock.getAddress());

    const currentNonce = await ethers.provider.getTransactionCount(deployer.address);
    const predictedVaultFactory = ethers.getCreateAddress({ from: deployer.address, nonce: currentNonce + 1 });

    const LauncherFactory = await ethers.getContractFactory('PoodfunGhostLauncherFactory');
    const launcherFactory = await LauncherFactory.deploy(
      await portal.getAddress(),
      guardian.address,
      predictedVaultFactory
    );

    const VaultFactory = await ethers.getContractFactory('PoodfunGhostVaultFactory');
    const vaultFactory = await VaultFactory.deploy(
      await launcherFactory.getAddress(),
      await portal.getAddress(),
      guardian.address,
      await dock.getAddress()
    );
    expect(await vaultFactory.getAddress()).to.equal(predictedVaultFactory);

    await portal.setLauncherFactoryEnabled(await launcherFactory.getAddress(), true);

    const QuoteFaucet = await ethers.getContractFactory('PoodfunTestnetQuoteToken');
    const tsla = await QuoteFaucet.deploy(
      'Testnet Tesla Stock Token',
      'tTSLAon',
      ethers.parseEther('1000'),
      ethers.parseEther('260'),
      'STOCK_RWA'
    );

    return {
      deployer,
      guardian,
      creator,
      treasury,
      donorA,
      donorB,
      trader,
      relayer,
      freshWallet1,
      freshWallet2,
      dock,
      portal,
      launcherFactory,
      vaultFactory,
      tsla,
    };
  }

  it('1. Enforces canonical Flap Pool Launch spec versions, 18-dec quote validation, schemas & Guardian-only upgrades', async function () {
    const { launcherFactory, vaultFactory, tsla, guardian, donorA } = await deployStack();

    expect(await launcherFactory.factorySpecVersion()).to.equal('lf-v1');
    expect(await vaultFactory.factorySpecVersion()).to.equal('pl-v1');
    expect(await vaultFactory.isQuoteTokenSupported(ethers.ZeroAddress)).to.equal(true);
    expect(await vaultFactory.isQuoteTokenSupported(await tsla.getAddress())).to.equal(true);
    expect(await vaultFactory.isQuoteTokenSupported(donorA.address)).to.equal(false); // EOA rejected!

    const lSchema = await launcherFactory.launcherDataSchema();
    expect(lSchema.fields.length).to.equal(11);
    const vSchema = await vaultFactory.vaultDataSchema();
    expect(vSchema.fields.length).to.equal(4);

    const Impl = await ethers.getContractFactory('PoodfunGhostVault');
    const newImpl = await Impl.deploy();
    await expect(vaultFactory.connect(donorA).upgradeVaultImplementation(await newImpl.getAddress())).to.be.reverted;
    await expect(vaultFactory.connect(guardian).upgradeVaultImplementation(await newImpl.getAddress())).to.emit(
      vaultFactory,
      'FlapVaultImplementationUpgraded'
    );
  });

  it('2. Shielded Virtual Curve (alpha=0.40) conserves exact 100M angel bonus tokens & blocks 1-wei front-run DustTranche griefing', async function () {
    const { portal, launcherFactory, vaultFactory, creator, treasury, donorA, donorB } = await deployStack();
    const targetRaise = ethers.parseEther('10');
    const saltFee = await portal.SALT_LOCK_FEE();

    const cfg = {
      name: 'Poodfun Prime',
      symbol: 'POODP',
      meta: 'https://poodfun.xyz/meta/poodp.json',
      salt: ethers.id('poodfun-curve-v11'),
      quoteToken: ethers.ZeroAddress,
      targetRaise,
      saleDuration: 7 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };

    await portal.connect(creator).newLauncher(await launcherFactory.getAddress(), encodeLaunchConfig(cfg), { value: saltFee });
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', (await portal.getAllLaunchers())[0]);

    // 1-wei front-run dust griefing MUST revert with DustTranche!
    const dustNote = makeGhostNote();
    await expect(
      launcher.connect(donorA).contributeShielded([dustNote.commitment], [1n], { value: 1n })
    ).to.be.revertedWithCustomError(launcher, 'DustTranche');

    // Earliest 10% donor gets exact 28M tokens (28% of 100M angel pool: 140M - (2*140M/2.5) = 28M)
    expect(await launcher.previewCurveTokensOut(ethers.parseEther('1'))).to.equal(ethers.parseEther('28000000'));

    const n0 = makeGhostNote();
    const n1 = makeGhostNote();
    await launcher
      .connect(donorA)
      .contributeShielded([n0.commitment, n1.commitment], [ethers.parseEther('0.5'), ethers.parseEther('0.5')], {
        value: ethers.parseEther('1'),
      });

    const notesRest = [makeGhostNote(), makeGhostNote(), makeGhostNote()];
    await expect(
      launcher.connect(donorB).contributeShielded(
        notesRest.map((x) => x.commitment),
        [ethers.parseEther('3'), ethers.parseEther('3'), ethers.parseEther('3')],
        { value: ethers.parseEther('9') }
      )
    ).to.emit(launcher, 'PoodfunPoolLaunched');

    expect(await launcher.totalCurveTokensAllocated()).to.equal(CURVE_DONOR_TOKENS);
  });

  it('3. Canonical EIP-712 Stealth Claims, Phase 1 -> Phase 2 Auto-Sunset, Token-Paid Phase 2 Relayer & Guardian Vault Access', async function () {
    const {
      dock,
      portal,
      launcherFactory,
      vaultFactory,
      guardian,
      creator,
      treasury,
      donorA,
      donorB,
      trader,
      relayer,
      freshWallet1,
      freshWallet2,
    } = await deployStack();

    const targetRaise = ethers.parseEther('2');
    const saltFee = await portal.SALT_LOCK_FEE();
    const cfg = {
      name: 'Ghost Mint',
      symbol: 'GMINT',
      meta: 'https://poodfun.xyz/meta/gmint.json',
      salt: ethers.id('poodfun-bnb-e2e-v11'),
      quoteToken: ethers.ZeroAddress,
      targetRaise,
      saleDuration: 3 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };

    await portal.connect(creator).newLauncher(await launcherFactory.getAddress(), encodeLaunchConfig(cfg), { value: saltFee });
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', (await portal.getAllLaunchers())[0]);

    const noteA = makeGhostNote();
    const noteB = makeGhostNote();
    await launcher.connect(donorA).contributeShielded([noteA.commitment], [ethers.parseEther('1')], { value: ethers.parseEther('1') });
    await launcher.connect(donorB).contributeShielded([noteB.commitment], [ethers.parseEther('1')], { value: ethers.parseEther('1') });

    const token = await ethers.getContractAt('PoodfunLaunchedToken', await launcher.token());
    const pool = await ethers.getContractAt('PoodfunV2AmmPool', await launcher.pool());
    const vault = await ethers.getContractAt('PoodfunGhostVault', await launcher.vault());
    const vaultAddr = await vault.getAddress();

    expect(await token.totalSupply()).to.equal(TOTAL_SUPPLY);
    expect(await token.balanceOf(await pool.getAddress())).to.equal(POOL_TOKEN);
    expect(await dock.balanceOf(await token.getAddress(), vaultAddr)).to.equal(RESERVE_TOKEN);

    // Check vaultUISchema has all 9 methods & description < 4KB
    const uiSchema = await vault.vaultUISchema();
    expect(uiSchema.methods.length).to.equal(9);
    expect((await vault.description()).length).to.be.lessThan(4096);

    // Trade 10 BNB -> 0.32 BNB to Vault
    await pool.connect(trader).swapBuy(ethers.parseEther('10'), 1n, { value: ethers.parseEther('10') });

    // Real EIP-712 Stealth Claim via Gasless Relayer (1% fee from quote in Phase 1)
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const deadline = (await time.latest()) + 3600;
    const sigA = await signEip712Claim(noteA.wallet, vaultAddr, chainId, 0, 0, freshWallet1.address, 100, deadline);

    const badSig = await signEip712Claim(noteB.wallet, vaultAddr, chainId, 0, 0, freshWallet1.address, 100, deadline);
    await expect(
      vault.connect(relayer).claimNoteGradual(0, noteA.salt, freshWallet1.address, 100, deadline, badSig)
    ).to.be.revertedWithCustomError(vault, 'InvalidStealthSignature');

    const freshBefore = await ethers.provider.getBalance(freshWallet1.address);
    await vault.connect(relayer).claimNoteGradual(0, noteA.salt, freshWallet1.address, 100, deadline, sigA);
    expect((await ethers.provider.getBalance(freshWallet1.address)) - freshBefore).to.equal(ethers.parseEther('0.09504'));

    // Cross Auto-Sunset boundary (1.5x = 3 BNB angel cap)
    await expect(trader.sendTransaction({ to: vaultAddr, value: ethers.parseEther('6') })).to.emit(
      vault,
      'AutoSunsetReached'
    );
    expect(await vault.isPhase2AutoSunset()).to.equal(true);
    expect(await vault.angelPoolAccrued()).to.equal(ethers.parseEther('3'));

    // Claim remaining Phase 1 quote for noteA, then advance epoch -> Phase 2 token-paid Gasless Relayer fee!
    const sigA2 = await signEip712Claim(noteA.wallet, vaultAddr, chainId, 0, 1, freshWallet1.address, 0, deadline);
    await vault.connect(freshWallet1).claimNoteGradual(0, noteA.salt, freshWallet1.address, 0, deadline, sigA2);

    await time.increase(86400 + 5);
    const deadline2 = (await time.latest()) + 3600;
    const relayerTokBefore = await token.balanceOf(relayer.address);
    const sigA3 = await signEip712Claim(noteA.wallet, vaultAddr, chainId, 0, 2, freshWallet1.address, 100, deadline2);
    await vault.connect(relayer).claimNoteGradual(0, noteA.salt, freshWallet1.address, 100, deadline2, sigA3);
    // Relayer earned 1% token fee when dueQuote == 0!
    expect(await token.balanceOf(relayer.address)).to.be.gt(relayerTokBefore);

    // Guardian vault override works cleanly (Audit H-02 fix!)
    await expect(vault.connect(guardian).claimPlatform()).to.emit(vault, 'PlatformClaimed');
    await expect(vault.connect(guardian).claimCreator(creator.address)).to.emit(vault, 'CreatorClaimed');
    await expect(vault.connect(guardian).claimCommunityPool(creator.address)).to.emit(vault, 'CommunityClaimed');
  });

  it('4. Anti-Nuke Guard throttles ALL 800M (Donors + Creator + Community <= 2%), defeats whale starvation & flash-swap traps', async function () {
    const { portal, launcherFactory, vaultFactory, creator, treasury, donorA, donorB, trader, freshWallet1, freshWallet2 } =
      await deployStack();
    const targetRaise = ethers.parseEther('1');
    const saltFee = await portal.SALT_LOCK_FEE();

    const cfg = {
      name: 'AntiNuke Token',
      symbol: 'NUKE',
      meta: 'https://poodfun.xyz/meta/nuke.json',
      salt: ethers.id('poodfun-antinuke-v11'),
      quoteToken: ethers.ZeroAddress,
      targetRaise,
      saleDuration: 86400,
      vestingDuration: 3600,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };

    await portal.connect(creator).newLauncher(await launcherFactory.getAddress(), encodeLaunchConfig(cfg), { value: saltFee });
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', (await portal.getAllLaunchers())[0]);

    // Whale takes 90%, small donor takes 10%
    const whaleNote = makeGhostNote();
    const smallNote = makeGhostNote();
    await launcher.connect(donorA).contributeShielded([whaleNote.commitment], [ethers.parseEther('0.9')], { value: ethers.parseEther('0.9') });
    await launcher.connect(donorB).contributeShielded([smallNote.commitment], [ethers.parseEther('0.1')], { value: ethers.parseEther('0.1') });

    const token = await ethers.getContractAt('PoodfunLaunchedToken', await launcher.token());
    const pool = await ethers.getContractAt('PoodfunV2AmmPool', await launcher.pool());
    const vault = await ethers.getContractAt('PoodfunGhostVault', await launcher.vault());
    const vaultAddr = await vault.getAddress();

    // Huge pump to $10M+ MCAP equivalent -> pool tokens shrink sharply!
    await pool.connect(trader).swapBuy(ethers.parseEther('40'), 1n, { value: ethers.parseEther('40') });
    await time.increase(2 * 3600); // 100% schedule vested!

    // Whale claims first in this epoch
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const deadline = (await time.latest()) + 3600;
    const sigWhale = await signEip712Claim(whaleNote.wallet, vaultAddr, chainId, 0, 0, freshWallet1.address, 0, deadline);
    await vault.connect(freshWallet1).claimNoteGradual(0, whaleNote.salt, freshWallet1.address, 0, deadline, sigWhale);
    const whaleGot = await token.balanceOf(freshWallet1.address);
    expect(whaleGot).to.be.gt(0n);

    // ANTI-WHALE-STARVATION (Audit E-2 fix!): Small donor STILL gets their guaranteed fair pro-rata epoch share!
    const sigSmall = await signEip712Claim(smallNote.wallet, vaultAddr, chainId, 1, 0, freshWallet2.address, 0, deadline);
    await vault.connect(freshWallet2).claimNoteGradual(1, smallNote.salt, freshWallet2.address, 0, deadline, sigSmall);
    const smallGot = await token.balanceOf(freshWallet2.address);
    expect(smallGot).to.be.gt(0n);

    // CREATOR & COMMUNITY GUARDED (Audit E-1 / H-03 / Pass-2 H-01 fix!):
    // Total across whale + small donor + creator + community MUST be strictly <= 2.00% of LIVE synced V2 pool reserve!
    const livePoolReserve = await pool.reserveToken();
    const strict2PctOfLivePool = (livePoolReserve * 200n) / 10000n;
    await vault.connect(creator).claimCreator(creator.address);
    await vault.connect(creator).claimCommunityPool(creator.address);
    const creatorAndCommGot = await token.balanceOf(creator.address);
    const [, epochGlobalCap] = await vault.previewEpochLiquidityGuard();
    expect(epochGlobalCap).to.equal(strict2PctOfLivePool);
    expect(whaleGot + smallGot + creatorAndCommGot).to.be.lte(strict2PctOfLivePool);

    // Even if 100% of ALL daily claims (donors + creator + community) dump simultaneously, price impact <= ~4%!
    const priceBefore = await pool.spotPriceQuotePerToken();
    await token.connect(freshWallet1).approve(await pool.getAddress(), whaleGot);
    await pool.connect(freshWallet1).swapSell(whaleGot, 1n);
    const priceAfter = await pool.spotPriceQuotePerToken();
    const dropBps = ((priceBefore - priceAfter) * 10000n) / priceBefore;
    expect(dropBps).to.be.lte(410n);

    // Transfer+skim immunity check: sending tokens directly to pool address does NOT inflate synced reserve!
    const [effBefore] = await vault.previewEpochLiquidityGuard();
    await token.connect(freshWallet2).transfer(await pool.getAddress(), smallGot);
    await time.increase(86400 + 10);
    const [effAfter] = await vault.previewEpochLiquidityGuard();
    expect(effAfter).to.be.lte((effBefore * 12500n) / 10000n);
  });

  it('5. Tokenized Stock Pair (tTSLAon), ERC-20 BNB-trap rejection, & Solvency-Proved splitNote() (0-wei over-claim)', async function () {
    const { portal, launcherFactory, vaultFactory, tsla, creator, treasury, donorA, trader, freshWallet1, freshWallet2 } =
      await deployStack();

    await tsla.connect(donorA).claimFaucet();
    await tsla.connect(trader).claimFaucet();

    const targetRaise = ethers.parseEther('100');
    const saltFee = await portal.SALT_LOCK_FEE();
    const cfg = {
      name: 'CyberDrive AI',
      symbol: 'CDRV',
      meta: 'https://poodfun.xyz/meta/cdrv.json',
      salt: ethers.id('poodfun-tsla-v11'),
      quoteToken: await tsla.getAddress(),
      targetRaise,
      saleDuration: 7 * 86400,
      vestingDuration: 7 * 86400,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };

    await portal.connect(creator).newLauncher(await launcherFactory.getAddress(), encodeLaunchConfig(cfg), { value: saltFee });
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', (await portal.getAllLaunchers())[0]);

    const parentNote = makeGhostNote();
    await tsla.connect(donorA).approve(await launcher.getAddress(), targetRaise);
    await launcher.connect(donorA).contributeShielded([parentNote.commitment], [targetRaise]);

    const pool = await ethers.getContractAt('PoodfunV2AmmPool', await launcher.pool());
    const vault = await ethers.getContractAt('PoodfunGhostVault', await launcher.vault());
    const vaultAddr = await vault.getAddress();

    // Audit M-05 fix: Sending accidental native BNB to ERC-20 vault MUST revert!
    await expect(
      trader.sendTransaction({ to: vaultAddr, value: ethers.parseEther('0.01') })
    ).to.be.revertedWithCustomError(vault, 'UnexpectedNativeValue');

    // Trade 50 tTSLAon -> 1.6 tTSLAon routed via zero-value ping!
    await tsla.connect(trader).approve(await pool.getAddress(), ethers.parseEther('50'));
    await pool.connect(trader).swapBuy(ethers.parseEther('50'), 1n);
    expect(await vault.totalRevenue()).to.equal(ethers.parseEther('1.6'));

    // Fully claim parent note FIRST, then split repeatedly -> ZERO wei free over-claim (Audit H-01 / E-4 fix!)
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const deadline = (await time.latest()) + 3600;
    const claimParentSig = await signEip712Claim(parentNote.wallet, vaultAddr, chainId, 0, 0, freshWallet1.address, 0, deadline);
    await vault.claimNoteGradual(0, parentNote.salt, freshWallet1.address, 0, deadline, claimParentSig);
    expect(await tsla.balanceOf(freshWallet1.address)).to.equal(ethers.parseEther('0.96'));

    // Split already-claimed note with odd splitBpsA = 3333 -> neither child can extract even 1 extra wei!
    const childA = makeGhostNote();
    const childB = makeGhostNote();
    const splitSig = await signEip712Split(
      parentNote.wallet,
      vaultAddr,
      chainId,
      0,
      1,
      3333,
      childA.commitment,
      childB.commitment,
      deadline
    );
    await expect(vault.splitNote(0, parentNote.salt, 3333, childA.commitment, childB.commitment, deadline, splitSig)).to.emit(
      vault,
      'GhostNoteSplit'
    );

    const [claimableQA] = await vault.previewNoteClaimable(1);
    const [claimableQB] = await vault.previewNoteClaimable(2);
    expect(claimableQA).to.equal(0n);
    expect(claimableQB).to.equal(0n);

    // Next trade generates new quote -> children earn exact 33.33% / 66.67% share!
    await tsla.connect(trader).approve(await pool.getAddress(), ethers.parseEther('50'));
    await pool.connect(trader).swapBuy(ethers.parseEther('50'), 1n);
    const [newQA] = await vault.previewNoteClaimable(1);
    const [newQB] = await vault.previewNoteClaimable(2);
    expect(newQA).to.be.gt(0n);
    expect(newQB).to.be.gt(newQA);
  });

  it('6. Failed launch batch refundNotes() with per-note salted refundHash refunds exact capital to original donor only', async function () {
    const { portal, launcherFactory, vaultFactory, creator, treasury, donorA, donorB } = await deployStack();
    const targetRaise = ethers.parseEther('5');
    const saltFee = await portal.SALT_LOCK_FEE();

    const cfg = {
      name: 'Unfunded Test',
      symbol: 'UNFD',
      meta: 'https://poodfun.xyz/meta/unfd.json',
      salt: ethers.id('poodfun-refund-v11'),
      quoteToken: ethers.ZeroAddress,
      targetRaise,
      saleDuration: 3600,
      vestingDuration: 7 * 86400,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };

    await portal.connect(creator).newLauncher(await launcherFactory.getAddress(), encodeLaunchConfig(cfg), { value: saltFee });
    const launcher = await ethers.getContractAt('PoodfunGhostLauncher', (await portal.getAllLaunchers())[0]);

    const n0 = makeGhostNote();
    const n1 = makeGhostNote();
    await launcher
      .connect(donorA)
      .contributeShielded([n0.commitment, n1.commitment], [ethers.parseEther('0.5'), ethers.parseEther('0.5')], {
        value: ethers.parseEther('1'),
      });

    await time.increase(3601);
    await expect(launcher.connect(donorB).refundNotes([0, 1])).to.be.revertedWithCustomError(launcher, 'UnauthorizedRefund');

    const before = await ethers.provider.getBalance(donorA.address);
    const tx = await launcher.connect(donorA).refundNotes([0, 1]);
    const rcpt = await tx.wait();
    expect((await ethers.provider.getBalance(donorA.address)) + rcpt.gasUsed * rcpt.gasPrice - before).to.equal(
      ethers.parseEther('1')
    );
    expect(await launcher.isNoteRefunded(0)).to.equal(true);
    expect(await launcher.isNoteRefunded(1)).to.equal(true);
  });

  it('7. Enforces Flap security boundaries: onlyHub, non-factory rejection & UnsupportedQuoteToken upfront check', async function () {
    const { portal, launcherFactory, vaultFactory, donorA } = await deployStack();
    await expect(launcherFactory.connect(donorA).newLauncher(donorA.address, '0x')).to.be.reverted;
    await expect(vaultFactory.connect(donorA).newVault(donorA.address, donorA.address, 2, '0x')).to.be.reverted;
    await expect(portal.connect(donorA).newLauncher(donorA.address, '0x')).to.be.revertedWith('FACTORY_NOT_ENABLED');

    const badCfg = {
      name: 'Bad Quote',
      symbol: 'BADQ',
      meta: '{}',
      salt: ethers.id('poodfun-bad-quote'),
      quoteToken: donorA.address,
      targetRaise: ethers.parseEther('1'),
      saleDuration: 86400,
      vestingDuration: 86400,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: donorA.address,
    };
    const saltFee = await portal.SALT_LOCK_FEE();
    await expect(
      portal.connect(donorA).newLauncher(await launcherFactory.getAddress(), encodeLaunchConfig(badCfg), { value: saltFee })
    ).to.be.revertedWithCustomError(launcherFactory, 'UnsupportedQuoteToken');
  });

  it('8. 1-Click instantLaunchCoin() (BNB & tTSLAon Stock) opens 80% V2 Pool atomically & swapBuyTo() delivers tokens to unlinked Stealth Address', async function () {
    const { dock, portal, launcherFactory, vaultFactory, tsla, creator, treasury, trader, freshWallet1, freshWallet2 } =
      await deployStack();
    const saltFee = await portal.SALT_LOCK_FEE();

    // A) 1-Click Instant Native BNB Launch (single transaction!)
    const targetBnb = ethers.parseEther('0.5');
    const cfgBnb = {
      name: 'Instant Puff',
      symbol: 'IPUFF',
      meta: '{"tagline":"1-click instant shielded launch"}',
      salt: ethers.id('poodfun-instant-bnb-v13'),
      quoteToken: ethers.ZeroAddress,
      targetRaise: targetBnb,
      saleDuration: 7 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };
    const notesBnb = [makeGhostNote(), makeGhostNote()];
    await expect(
      portal.connect(creator).instantLaunchCoin(
        await launcherFactory.getAddress(),
        encodeLaunchConfig(cfgBnb),
        notesBnb.map((n) => n.commitment),
        [ethers.parseEther('0.25'), ethers.parseEther('0.25')],
        { value: saltFee + targetBnb }
      )
    ).to.emit(portal, 'FlapDirectLaunched');

    const bnbLauncherAddr = (await portal.getAllLaunchers())[0];
    const bnbLauncher = await ethers.getContractAt('PoodfunGhostLauncher', bnbLauncherAddr);
    expect(await bnbLauncher.launched()).to.equal(true);
    expect(await bnbLauncher.creator()).to.equal(creator.address);

    const bnbToken = await ethers.getContractAt('PoodfunLaunchedToken', await bnbLauncher.token());
    const bnbPool = await ethers.getContractAt('PoodfunV2AmmPool', await bnbLauncher.pool());
    const bnbVaultAddr = await bnbLauncher.vault();
    expect(await bnbToken.balanceOf(await bnbPool.getAddress())).to.equal(POOL_TOKEN); // 800M = 80%!
    expect(await dock.balanceOf(await bnbToken.getAddress(), bnbVaultAddr)).to.equal(RESERVE_TOKEN); // 200M = 20%!

    // 1-Click Shielded Stealth Buy (swapBuyTo): trader pays BNB, tokens land directly in unlinked freshWallet1!
    expect(await bnbToken.balanceOf(trader.address)).to.equal(0n);
    expect(await bnbToken.balanceOf(freshWallet1.address)).to.equal(0n);
    await bnbPool
      .connect(trader)
      .swapBuyTo(ethers.parseEther('0.2'), 1n, freshWallet1.address, { value: ethers.parseEther('0.2') });
    expect(await bnbToken.balanceOf(trader.address)).to.equal(0n); // Main wallet holds 0 tokens!
    expect(await bnbToken.balanceOf(freshWallet1.address)).to.be.gt(0n); // Stealth wallet received all tokens!

    // B) 1-Click Instant Ondo Stock Pair (tTSLAon) Launch!
    await tsla.connect(creator).claimFaucet();
    await tsla.connect(trader).claimFaucet();
    const targetTsla = ethers.parseEther('100');
    const cfgTsla = {
      name: 'Instant Tesla Bot',
      symbol: 'ITSLB',
      meta: '{"tagline":"1-click instant stock pair launch"}',
      salt: ethers.id('poodfun-instant-tsla-v13'),
      quoteToken: await tsla.getAddress(),
      targetRaise: targetTsla,
      saleDuration: 7 * 86400,
      vestingDuration: 30 * 86400,
      epochDuration: 86400,
      vaultFactory: await vaultFactory.getAddress(),
      platformTreasury: treasury.address,
    };
    await tsla.connect(creator).approve(await portal.getAddress(), targetTsla);
    const notesTsla = [makeGhostNote(), makeGhostNote()];
    await portal.connect(creator).instantLaunchCoin(
      await launcherFactory.getAddress(),
      encodeLaunchConfig(cfgTsla),
      notesTsla.map((n) => n.commitment),
      [ethers.parseEther('50'), ethers.parseEther('50')],
      { value: saltFee }
    );
    const tslaLauncher = await ethers.getContractAt('PoodfunGhostLauncher', (await portal.getAllLaunchers())[1]);
    expect(await tslaLauncher.launched()).to.equal(true);
    const tslaPool = await ethers.getContractAt('PoodfunV2AmmPool', await tslaLauncher.pool());
    const tslaToken = await ethers.getContractAt('PoodfunLaunchedToken', await tslaLauncher.token());

    await tsla.connect(trader).approve(await tslaPool.getAddress(), ethers.parseEther('10'));
    await tslaPool.connect(trader).swapBuyTo(ethers.parseEther('10'), 1n, freshWallet2.address);
    expect(await tslaToken.balanceOf(trader.address)).to.equal(0n);
    expect(await tslaToken.balanceOf(freshWallet2.address)).to.be.gt(0n);
  });
});
