const fs = require('fs');
const path = require('path');

const ZERO = '0x0000000000000000000000000000000000000000';

function resolveBuildInfoForContract(artifactsRoot, filePath, contractName) {
  const dbgPath = path.join(artifactsRoot, filePath, `${contractName}.dbg.json`);
  if (fs.existsSync(dbgPath)) {
    const dbg = JSON.parse(fs.readFileSync(dbgPath, 'utf8'));
    const fullBi = path.resolve(path.dirname(dbgPath), dbg.buildInfo);
    if (fs.existsSync(fullBi)) return JSON.parse(fs.readFileSync(fullBi, 'utf8'));
  }
  // Audit MEDIUM-7: Search ALL build-info files for the exact contractIdentifier match (newest first)
  const biDir = path.join(artifactsRoot, 'build-info');
  const files = fs
    .readdirSync(biDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ f, mtime: fs.statSync(path.join(biDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);

  for (const { f } of files) {
    const bi = JSON.parse(fs.readFileSync(path.join(biDir, f), 'utf8'));
    if (bi?.output?.contracts?.[filePath]?.[contractName]) return bi;
  }
  throw new Error(`No build-info found containing ${filePath}:${contractName}; compile first.`);
}

async function pollVerificationJob(verificationId) {
  const pollUrl = `https://sourcify.dev/server/v2/verify/${verificationId}`;
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const res = await fetch(pollUrl);
      const json = await res.json().catch(() => ({}));
      if (json.isJobCompleted) return json;
    } catch {
      // Transient poll error; retry next tick
    }
  }
  return { isJobCompleted: false, error: 'POLL_TIMEOUT' };
}

async function fetchWithRetry(url, init, maxAttempts = 4) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(url, init);
    if (res.status !== 429 && res.status < 500) return res;
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, attempt * 2500));
    } else {
      return res;
    }
  }
}

async function main() {
  const depPath = path.resolve(__dirname, '../deployments/bscTestnet.json');
  const artifactsRoot = path.resolve(__dirname, '../artifacts');
  const dep = JSON.parse(fs.readFileSync(depPath, 'utf8'));

  // Audit MEDIUM-7: Case-insensitive creationTxHashes map
  const txHashesLower = {};
  for (const [addr, hash] of Object.entries(dep.creationTxHashes || {})) {
    txHashesLower[addr.toLowerCase()] = hash;
  }

  const targets = [
    ...(dep.zkPrivacy?.PoodfunPoseidonT3
      ? [{ name: 'PoodfunPoseidonT3 (BN254 Poseidon)', address: dep.zkPrivacy.PoodfunPoseidonT3, contract: 'src/poodfun/zk/PoodfunPoseidonT3.sol:PoodfunPoseidonT3' }]
      : []),
    ...(dep.zkPrivacy?.Groth16ShieldedClaimVerifier
      ? [{ name: 'Groth16ShieldedClaimVerifier', address: dep.zkPrivacy.Groth16ShieldedClaimVerifier, contract: 'src/poodfun/zk/Groth16ShieldedClaimVerifier.sol:Groth16ShieldedClaimVerifier' }]
      : []),
    ...(dep.zkPrivacy?.PoodfunZkShieldedPool
      ? [{ name: 'PoodfunZkShieldedPool (Depth-16 Merkle)', address: dep.zkPrivacy.PoodfunZkShieldedPool, contract: 'src/poodfun/zk/PoodfunZkShieldedPool.sol:PoodfunZkShieldedPool' }]
      : []),
    { name: 'PoodfunGhostLauncherFactory (Canonical)', address: dep.canonicalFlapFactories.PoodfunGhostLauncherFactory, contract: 'src/poodfun/PoodfunGhostLauncherFactory.sol:PoodfunGhostLauncherFactory' },
    { name: 'PoodfunGhostLauncher Beacon (Canonical)', address: dep.canonicalFlapFactories.PoodfunGhostLauncherBeacon, contract: 'solady/src/utils/UpgradeableBeacon.sol:UpgradeableBeacon' },
    { name: 'PoodfunGhostLauncher Impl (Canonical)', address: dep.canonicalFlapFactories.PoodfunGhostLauncherImpl, contract: 'src/poodfun/PoodfunGhostLauncher.sol:PoodfunGhostLauncher' },
    { name: 'PoodfunGhostVaultFactory (Canonical)', address: dep.canonicalFlapFactories.PoodfunGhostVaultFactory, contract: 'src/poodfun/PoodfunGhostVaultFactory.sol:PoodfunGhostVaultFactory' },
    { name: 'PoodfunGhostVault Beacon (Canonical)', address: dep.canonicalFlapFactories.PoodfunGhostVaultBeacon, contract: 'solady/src/utils/UpgradeableBeacon.sol:UpgradeableBeacon' },
    { name: 'PoodfunGhostVault Impl (Canonical)', address: dep.canonicalFlapFactories.PoodfunGhostVaultImpl, contract: 'src/poodfun/PoodfunGhostVault.sol:PoodfunGhostVault' },
    { name: 'PoodfunTestnetTokenDock', address: dep.interactiveTestnet.PoodfunTestnetTokenDock, contract: 'src/testnet/PoodfunTestnetPortal.sol:PoodfunTestnetTokenDock' },
    { name: 'PoodfunTestnetPortal', address: dep.interactiveTestnet.PoodfunTestnetPortal, contract: 'src/testnet/PoodfunTestnetPortal.sol:PoodfunTestnetPortal' },
    { name: 'PoodfunGhostLauncherFactory (Testnet Hub)', address: dep.interactiveTestnet.PoodfunGhostLauncherFactory, contract: 'src/poodfun/PoodfunGhostLauncherFactory.sol:PoodfunGhostLauncherFactory' },
    { name: 'PoodfunGhostLauncher Beacon (Testnet Hub)', address: dep.interactiveTestnet.PoodfunGhostLauncherBeacon, contract: 'solady/src/utils/UpgradeableBeacon.sol:UpgradeableBeacon' },
    { name: 'PoodfunGhostLauncher Impl (Testnet Hub)', address: dep.interactiveTestnet.PoodfunGhostLauncherImpl, contract: 'src/poodfun/PoodfunGhostLauncher.sol:PoodfunGhostLauncher' },
    { name: 'PoodfunGhostVaultFactory (Testnet Hub)', address: dep.interactiveTestnet.PoodfunGhostVaultFactory, contract: 'src/poodfun/PoodfunGhostVaultFactory.sol:PoodfunGhostVaultFactory' },
    { name: 'PoodfunGhostVault Beacon (Testnet Hub)', address: dep.interactiveTestnet.PoodfunGhostVaultBeacon, contract: 'solady/src/utils/UpgradeableBeacon.sol:UpgradeableBeacon' },
    { name: 'PoodfunGhostVault Impl (Testnet Hub)', address: dep.interactiveTestnet.PoodfunGhostVaultImpl, contract: 'src/poodfun/PoodfunGhostVault.sol:PoodfunGhostVault' },
    ...Object.entries(dep.quoteTokens)
      .filter(([k]) => k !== 'tBNB')
      .map(([k, v]) => ({ name: `PoodfunTestnetQuoteToken (${k})`, address: v.address, contract: 'src/testnet/PoodfunQuoteFaucet.sol:PoodfunTestnetQuoteToken' })),
    ...(dep.seededLaunches || []).flatMap((l) => [
      ...(l.token ? [{ name: `Seeded Token (${l.symbol})`, address: l.token, contract: 'src/testnet/PoodfunTestnetPortal.sol:PoodfunLaunchedToken' }] : []),
      ...(l.pool ? [{ name: `Seeded V2 AMM Pool (${l.symbol})`, address: l.pool, contract: 'src/testnet/PoodfunTestnetPortal.sol:PoodfunV2AmmPool' }] : []),
    ]),
  ].filter((t) => t.address && t.address.toLowerCase() !== ZERO);

  const results = [];
  let failures = 0;

  for (const t of targets) {
    const [filePath, contractName] = t.contract.split(':');
    const buildInfo = resolveBuildInfoForContract(artifactsRoot, filePath, contractName);
    const txHash = txHashesLower[t.address.toLowerCase()];
    const body = {
      stdJsonInput: buildInfo.input,
      compilerVersion: buildInfo.solcLongVersion,
      contractIdentifier: `${filePath}:${contractName}`,
      ...(txHash ? { creationTransactionHash: txHash } : {}),
    };

    const url = `https://sourcify.dev/server/v2/verify/97/${t.address}`;
    console.log(`Verifying ${t.name} @ ${t.address}...`);
    try {
      const res = await fetchWithRetry(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const initJson = await res.json().catch(() => ({}));
      let finalOutcome = initJson;

      if (res.status === 202 && initJson.verificationId) {
        finalOutcome = await pollVerificationJob(initJson.verificationId);
      }

      const match = finalOutcome?.contract?.match || finalOutcome?.match || null;
      const ok =
        (res.status === 409 && initJson.customCode === 'already_verified') ||
        match === 'exact_match' ||
        match === 'match';
      if (!ok) failures++;
      console.log(`  -> ${ok ? 'VERIFIED' : 'FAILED'} (HTTP ${res.status}, match=${match || initJson.customCode || 'unknown'})`);
      results.push({ ...t, httpStatus: res.status, ok, match, outcome: finalOutcome });
    } catch (e) {
      failures++;
      console.log(`  -> ERROR:`, e.message);
      results.push({ ...t, ok: false, error: e.message });
    }
    await new Promise((r) => setTimeout(r, 600));
  }

  fs.writeFileSync(path.resolve(__dirname, '../deployments/sourcify-verification.json'), JSON.stringify(results, null, 2));
  console.log(`\nSourcify verification complete: ${results.length - failures}/${results.length} verified.`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
