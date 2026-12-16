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
  // Fallback: newest build-info by mtimeMs
  const biDir = path.join(artifactsRoot, 'build-info');
  const files = fs
    .readdirSync(biDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ f, mtime: fs.statSync(path.join(biDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (files.length === 0) throw new Error('No build-info found; compile first.');
  return JSON.parse(fs.readFileSync(path.join(biDir, files[0].f), 'utf8'));
}

async function pollVerificationJob(verificationId) {
  const pollUrl = `https://sourcify.dev/server/v2/verify/${verificationId}`;
  for (let i = 0; i < 45; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const res = await fetch(pollUrl);
    const json = await res.json().catch(() => ({}));
    if (json.isJobCompleted) return json;
  }
  return { isJobCompleted: false, error: 'POLL_TIMEOUT' };
}

async function main() {
  const depPath = path.resolve(__dirname, '../deployments/bscTestnet.json');
  const artifactsRoot = path.resolve(__dirname, '../artifacts');
  const dep = JSON.parse(fs.readFileSync(depPath, 'utf8'));
  const txHashes = dep.creationTxHashes || {};

  const targets = [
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
    const body = {
      stdJsonInput: buildInfo.input,
      compilerVersion: buildInfo.solcLongVersion,
      contractIdentifier: `${filePath}:${contractName}`,
      ...(txHashes[t.address] ? { creationTransactionHash: txHashes[t.address] } : {}),
    };

    const url = `https://sourcify.dev/server/v2/verify/97/${t.address}`;
    console.log(`Verifying ${t.name} @ ${t.address}...`);
    try {
      const res = await fetch(url, {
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
    await new Promise((r) => setTimeout(r, 500));
  }

  fs.writeFileSync(path.resolve(__dirname, '../deployments/sourcify-verification.json'), JSON.stringify(results, null, 2));
  console.log(`\nSourcify verification complete: ${results.length - failures}/${results.length} verified.`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
