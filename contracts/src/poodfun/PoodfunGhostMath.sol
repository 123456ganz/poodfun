// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title PoodfunGhostMath (v3.1.0)
/// @notice Pure 512-bit safe mathematical primitives for Poodfun v3.1 (Groth16 ZK-SNARK):
///         - Fixed 1,000,000,000 (1B) supply: 800M (80%) Instant V2 Pool (LP burned) + 200M (20%) Guarded TokenDock
///           (150M Direct Trader Loyalty Rewards + 50M Creator Private Vesting)
///         - Liquidity-Guarded Dynamic Vesting: <= 2.00% of live synced V2 pool token reserve per 24h across ALL 200M.
library PoodfunGhostMath {
    uint256 internal constant TOTAL_SUPPLY = 1_000_000_000 ether;
    uint256 internal constant POOL_TOKEN = 800_000_000 ether; // 80% instant public V2 float (LP burned permanently)
    uint256 internal constant RESERVE_TOKEN = 200_000_000 ether; // 20% guarded in Flap TokenDockRouter

    uint256 internal constant TRADER_REWARD_TOKENS = 150_000_000 ether; // 15% Direct Trader Loyalty Rewards
    uint256 internal constant CREATOR_TOKENS = 50_000_000 ether; // 5% Creator Private Vesting (EIP-712 Ghost Notes)

    uint256 internal constant BPS = 10_000;
    uint256 internal constant MAX_DAILY_POOL_DEPTH_BPS = 200; // <= 2.00% of live synced V2 pool reserve per 24h

    /// @notice Compute Liquidity-Guarded max global token release per epoch across ALL 200M TokenDock supply.
    function epochLiquidityCeiling(uint256 v2PoolTokenReserve, uint256 epochDuration) internal pure returns (uint256) {
        uint256 dailyCap = mulDiv(v2PoolTokenReserve, MAX_DAILY_POOL_DEPTH_BPS, BPS);
        if (epochDuration >= 1 days) return dailyCap;
        return mulDiv(dailyCap, epochDuration, 1 days);
    }

    /// @notice Smooth per-second linear unlock (Audit L-05: eliminates coarse 1-bps jumps).
    function linearUnlocked(uint256 total, uint256 elapsedSec, uint256 vestingDuration) internal pure returns (uint256) {
        if (vestingDuration == 0 || elapsedSec >= vestingDuration) return total;
        return mulDiv(total, elapsedSec, vestingDuration);
    }

    /// @notice Continuous linear vesting progress in BPS (0..10_000) for UI display.
    function linearUnlockedBps(uint256 elapsedSec, uint256 vestingDuration) internal pure returns (uint256 bps) {
        if (vestingDuration == 0 || elapsedSec >= vestingDuration) return BPS;
        return mulDiv(elapsedSec, BPS, vestingDuration);
    }

    /// @notice 512-bit safe floor(a * b / denominator) (Remco Bloemen / Uniswap V3 algorithm).
    function mulDiv(uint256 a, uint256 b, uint256 denominator) internal pure returns (uint256 result) {
        unchecked {
            uint256 prod0;
            uint256 prod1;
            assembly {
                let mm := mulmod(a, b, not(0))
                prod0 := mul(a, b)
                prod1 := sub(sub(mm, prod0), lt(mm, prod0))
            }
            if (prod1 == 0) {
                require(denominator > 0, "DIV_ZERO");
                assembly {
                    result := div(prod0, denominator)
                }
                return result;
            }
            require(denominator > prod1, "MULDIV_OVERFLOW");
            uint256 remainder;
            assembly {
                remainder := mulmod(a, b, denominator)
                prod1 := sub(prod1, gt(remainder, prod0))
                prod0 := sub(prod0, remainder)
            }
            uint256 twos = denominator & (~denominator + 1);
            assembly {
                denominator := div(denominator, twos)
                prod0 := div(prod0, twos)
                twos := add(div(sub(0, twos), twos), 1)
            }
            prod0 |= prod1 * twos;
            uint256 inv = (3 * denominator) ^ 2;
            inv *= 2 - denominator * inv;
            inv *= 2 - denominator * inv;
            inv *= 2 - denominator * inv;
            inv *= 2 - denominator * inv;
            inv *= 2 - denominator * inv;
            inv *= 2 - denominator * inv;
            result = prod0 * inv;
        }
    }

    /// @notice 512-bit safe ceil(a * b / denominator). Guarantees zero downward rounding leaks in splitNote().
    function mulDivUp(uint256 a, uint256 b, uint256 denominator) internal pure returns (uint256 result) {
        result = mulDiv(a, b, denominator);
        if (mulmod(a, b, denominator) > 0) {
            require(result < type(uint256).max, "MULDIVUP_OVERFLOW");
            unchecked {
                result += 1;
            }
        }
    }
}
