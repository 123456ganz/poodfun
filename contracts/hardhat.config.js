require('@nomicfoundation/hardhat-toolbox');
const fs = require('fs');
const path = require('path');
const { subtask } = require('hardhat/config');
const { TASK_COMPILE_SOLIDITY_READ_FILE } = require('hardhat/builtin-tasks/task-names');

const REMAPPINGS = [
  ['solady/', 'solady/src/'],
  ['@openzeppelin-contracts-upgradeable/', '@openzeppelin/contracts-upgradeable/'],
  ['@openzeppelin/token/', '@openzeppelin/contracts/token/'],
  ['@openzeppelin/utils/', '@openzeppelin/contracts/utils/'],
  ['@openzeppelin/access/', '@openzeppelin/contracts/access/'],
  ['@openzeppelin/security/', '@openzeppelin/contracts/security/'],
];

subtask(TASK_COMPILE_SOLIDITY_READ_FILE).setAction(async (args, hre, runSuper) => {
  let content = await runSuper(args);
  // Rewrite Foundry-style remappings & `src/flap/` imports seamlessly without modifying immutable src/flap/
  const relFromSrc = path.relative(path.join(__dirname, 'src'), args.absolutePath).replace(/\\/g, '/');
  const depth = relFromSrc.split('/').length - 1;
  const prefixToSrc = depth === 0 ? './' : '../'.repeat(depth);

  content = content
    .split('\n')
    .map((line) => {
      if (!/^\s*import\s/.test(line)) return line;
      let out = line;
      if (out.includes('"src/flap/')) {
        out = out.replace('"src/flap/', `"${prefixToSrc}flap/`);
      }
      for (const [from, to] of REMAPPINGS) {
        if (out.includes(`"${from}`)) {
          out = out.replace(`"${from}`, `"${to}`);
        }
      }
      return out;
    })
    .join('\n');
  return content;
});

const DEPLOYER_KEY_FILE = path.resolve(
  __dirname,
  '../../veilfour-testnet-wallet/bsc-testnet-deployer.json'
);

function loadDeployerPrivateKey() {
  if (process.env.BSC_TESTNET_PRIVATE_KEY) {
    return [process.env.BSC_TESTNET_PRIVATE_KEY];
  }
  if (fs.existsSync(DEPLOYER_KEY_FILE)) {
    const data = JSON.parse(fs.readFileSync(DEPLOYER_KEY_FILE, 'utf8'));
    if (data.privateKey) return [data.privateKey];
  }
  return [];
}

const FORK_CHAIN = (process.env.FORK_CHAIN || '').toLowerCase();
const HARDHAT_NETWORK =
  FORK_CHAIN === 'bsc'
    ? {
        chainId: 56,
        forking: {
          url: process.env.BSC_RPC_URL || 'https://bsc-rpc.publicnode.com',
          enabled: true,
        },
        chains: {
          56: {
            hardforkHistory: {
              cancun: 0,
            },
          },
        },
      }
    : FORK_CHAIN === 'bsctest'
      ? {
          chainId: 97,
          forking: {
            url: process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com',
            enabled: true,
          },
          chains: {
            97: {
              hardforkHistory: {
                cancun: 0,
              },
            },
          },
        }
      : {
          chainId: 31337,
        };

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: '0.8.26',
    settings: {
      evmVersion: 'cancun',
      viaIR: true,
      optimizer: {
        enabled: true,
        runs: 1,
      },
    },
  },
  paths: {
    sources: './src',
    tests: './test',
    cache: './cache',
    artifacts: './artifacts',
  },
  networks: {
    hardhat: HARDHAT_NETWORK,
    bscTestnet: {
      url: process.env.BSC_TESTNET_RPC_URL || 'https://bsc-testnet-rpc.publicnode.com',
      chainId: 97,
      accounts: loadDeployerPrivateKey(),
    },
  },
  mocha: {
    timeout: 180000,
  },
};
