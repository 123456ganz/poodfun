export type NoticeTone = 'success' | 'info' | 'warning' | 'error';

export interface UserNotice {
  tone: NoticeTone;
  title: string;
  message: string;
  hint?: string;
}

interface ErrorLike {
  name?: string;
  code?: number | string;
  message?: string;
  shortMessage?: string;
  details?: string;
  metaMessages?: string[];
  cause?: unknown;
  data?: { errorName?: string; originalError?: { code?: number } };
}

function collectErrorSignals(err: unknown): { text: string; codes: Set<number>; names: Set<string> } {
  const parts: string[] = [];
  const codes = new Set<number>();
  const names = new Set<string>();
  const seen = new Set<unknown>();

  let cur: unknown = err;
  let depth = 0;
  while (cur && depth < 6 && !seen.has(cur)) {
    seen.add(cur);
    depth++;
    if (typeof cur === 'string') {
      parts.push(cur);
      break;
    }
    if (typeof cur === 'object') {
      const e = cur as ErrorLike;
      if (typeof e.name === 'string') {
        names.add(e.name);
        parts.push(e.name);
      }
      if (typeof e.code === 'number') codes.add(e.code);
      if (typeof e.data?.originalError?.code === 'number') codes.add(e.data.originalError.code);
      if (typeof e.data?.errorName === 'string') parts.push(e.data.errorName);
      if (typeof e.shortMessage === 'string') parts.push(e.shortMessage);
      if (typeof e.details === 'string') parts.push(e.details);
      if (Array.isArray(e.metaMessages)) parts.push(e.metaMessages.join(' '));
      if (typeof e.message === 'string') parts.push(e.message);
      cur = e.cause;
    } else {
      break;
    }
  }

  if (parts.length === 0) {
    try {
      parts.push(JSON.stringify(err, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? '');
    } catch {
      parts.push(String(err));
    }
  }

  return { text: parts.join(' ').toLowerCase(), codes, names };
}

export function toUserNotice(err: unknown, fallbackTitle = 'Transaction could not be completed'): UserNotice {
  const { text: lower, codes, names } = collectErrorSignals(err);

  if (
    codes.has(4001) ||
    lower.includes('user rejected') ||
    lower.includes('user denied') ||
    lower.includes('rejected the request') ||
    lower.includes('action_rejected')
  ) {
    return {
      tone: 'info',
      title: 'Signature cancelled',
      message: 'You dismissed the confirmation prompt in your wallet. No funds were moved.',
    };
  }

  if (lower.includes('no web3 wallet detected')) {
    return {
      tone: 'warning',
      title: 'No Web3 wallet detected',
      message: 'Install MetaMask, Rabby, or OKX Wallet in your browser to interact with Poodfun on BSC Testnet.',
    };
  }

  if (lower.includes('liquidityepochcapreached')) {
    return {
      tone: 'warning',
      title: '2% Pool-Depth Anti-Dump Ceiling Reached',
      message:
        'Your fair pro-rata 24-hour token release cap has been reached for this epoch to protect the live V2 chart from heavy sell pressure.',
      hint: 'Your remaining vested tokens remain safely escrowed in Flap TokenDock and unlock automatically in the next epoch.',
    };
  }

  if (lower.includes('nothingtoclaim')) {
    return {
      tone: 'info',
      title: 'Nothing available to claim yet',
      message: 'No new quote revenue or vested tokens have accrued since your last claim.',
      hint: 'Execute a buy or sell swap on the live V2 terminal to stream fresh trading tax revenue into the Vault.',
    };
  }

  if (lower.includes('noteretired')) {
    return {
      tone: 'warning',
      title: 'Ghost Note already split',
      message: 'This parent note was retired after an on-chain split. Claim from its active child notes instead.',
    };
  }

  if (lower.includes('invalidstealthsignature') || lower.includes('signatureexpired')) {
    return {
      tone: 'error',
      title: 'EIP-712 Stealth ticket invalid or expired',
      message: 'The bearer signature did not match this Ghost Note commitment or nonce.',
      hint: 'Verify you imported the exact Ghost Note receipt JSON for this launch, refresh the Vault, and retry.',
    };
  }

  if (lower.includes('dusttranche')) {
    return {
      tone: 'warning',
      title: 'Deposit slice below minimum tranche size',
      message: 'Each shielded tranche must be at least 0.1% of the LP target raise (unless filling the exact final remainder).',
      hint: 'Increase your deposit size slightly to clear the anti-dust protection threshold.',
    };
  }

  if (lower.includes('targetexceeded')) {
    return {
      tone: 'warning',
      title: 'Deposit exceeds remaining LP target',
      message: 'Another donor may have filled part of the Shielded Curve just before your transaction.',
      hint: 'Refresh the terminal and click "Fill 100%" to match the exact remaining target.',
    };
  }

  if (lower.includes('saleclosed') || lower.includes('launchinprogress')) {
    return {
      tone: 'info',
      title: 'Shielded fundraising window closed',
      message: 'This launch has either reached 100% LP target and migrated to V2 AMM, or passed its fundraising deadline.',
    };
  }

  if (lower.includes('refundunavailable')) {
    return {
      tone: 'info',
      title: 'Refund not available yet',
      message: 'Refunds only unlock after the fundraising deadline expires without reaching 100% LP target.',
    };
  }

  if (lower.includes('unauthorizedrefund')) {
    return {
      tone: 'warning',
      title: 'Connect the original depositor wallet to refund',
      message: 'Failed-launch refunds can only be claimed back to the exact wallet that funded that Ghost Note.',
    };
  }

  if (lower.includes('alreadyrefunded')) {
    return {
      tone: 'info',
      title: 'Ghost Note already refunded',
      message: 'This expired Ghost Note has already been refunded to its original depositor.',
    };
  }

  if (lower.includes('unauthorized')) {
    return {
      tone: 'warning',
      title: 'Wallet not authorized for this vault role',
      message: 'Only the designated Creator, Platform Treasury, or Flap Guardian wallet can execute this claim.',
    };
  }

  if (lower.includes('invalidsplitbps')) {
    return {
      tone: 'warning',
      title: 'Invalid split percentage',
      message: 'Both child notes must receive a non-zero principal and token share (between 10% and 90%).',
    };
  }

  if (lower.includes('unsupportedquotetoken')) {
    return {
      tone: 'warning',
      title: 'Unsupported quote token',
      message: 'Only native BNB or standard 18-decimal ERC-20 / Tokenized Stock pairs are supported on Poodfun.',
    };
  }

  if (lower.includes('invalidtarget') || lower.includes('invalidmetadatalength') || lower.includes('emptyfield')) {
    return {
      tone: 'warning',
      title: 'Launch parameters out of allowed bounds',
      message: 'Check that Name (<=64 bytes), Ticker (<=32 bytes), Tagline, and Target LP (<=100M) are within limits.',
    };
  }

  if (lower.includes('zeroaddress')) {
    return {
      tone: 'warning',
      title: 'Zero address not allowed',
      message: 'Provide a valid non-zero 0x BNB address before submitting.',
    };
  }

  if (lower.includes('slippageexceeded')) {
    return {
      tone: 'warning',
      title: 'Price moved during swap',
      message: 'The live V2 AMM price shifted beyond your 5% slippage guard before confirmation.',
      hint: 'Retry with a fresh quote or slightly smaller trade size.',
    };
  }

  if (lower.includes('transaction reverted on-chain')) {
    return {
      tone: 'error',
      title: 'Transaction reverted on-chain',
      message: 'The transaction was mined but reverted on BSC Testnet—no assets were lost beyond gas.',
      hint: 'Refresh live pool state and verify your balances before retrying.',
    };
  }

  if (
    lower.includes('insufficient funds') ||
    lower.includes('exceeds balance') ||
    lower.includes('transfer amount exceeds balance')
  ) {
    return {
      tone: 'warning',
      title: 'Insufficient wallet balance',
      message: 'Your wallet does not hold enough tBNB (for gas/LP) or quote tokens for this action.',
      hint: 'Open the Testnet Faucet in the top bar to mint free tUSDT, tUSD1, tTSLAon, tNVDAon, or tAAPLon instantly.',
    };
  }

  if (lower.includes('gas limit too high') || lower.includes('exceeds block gas limit')) {
    return {
      tone: 'warning',
      title: 'Network gas ceiling exceeded',
      message: 'BSC Testnet rejected the gas limit for this call. Retry in a moment with a smaller tranche count.',
    };
  }

  if (
    names.has('ChainMismatchError') ||
    lower.includes('chainmismatch') ||
    lower.includes('wallet_switchethereumchain') ||
    lower.includes('does not match the target chain')
  ) {
    return {
      tone: 'warning',
      title: 'Switch to BNB Smart Chain Testnet',
      message: 'Please approve switching your wallet to BSC Testnet (Chain ID 97) to interact with Poodfun.',
    };
  }

  if (lower.includes('failed to fetch') || lower.includes('timeout') || lower.includes('http request failed')) {
    return {
      tone: 'warning',
      title: 'BSC Testnet RPC busy',
      message: 'The public BNB Testnet node took too long to respond. Wait a few seconds and retry.',
    };
  }

  return {
    tone: 'error',
    title: fallbackTitle,
    message: 'The on-chain call did not succeed. Please check your inputs, token balance, and BSC Testnet (Chain ID 97) connection.',
  };
}
