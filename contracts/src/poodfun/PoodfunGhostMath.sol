// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title PoodfunGhostMath
/// @notice Pure 512-bit safe mathematical primitives for Poodfun's Shielded Virtual AMM Curve (x * y = k)
///         and Liquidity-Guarded Dynamic Vesting (<= 2.00% V2 Pool Depth Ceiling per 24h epoch).
library PoodfunGhostMath {
    uint256 internal constant TOTAL_SUPPLY = 1_000_000_000 ether;
    uint256 internal constant POOL_TOKEN = 800_000_000 ether; // 80% instant public float in PancakeSwap V2 Pool (LP burned)
    uint256 internal constant RESERVE_TOKEN = 200_000_000 ether; // 20% guarded in Flap TokenDockRouter

    uint256 internal constant CURVE_DONOR_TOKENS = 100_000_000 ether; // 10% Ghost LP Seeders / Angels (EIP-712 stealth notes)
    uint256 internal constant CREATOR_TOKENS = 20_000_000 ether; // 2% Creator linear vesting (guarded)
    uint256 internal constant COMMUNITY_TOKENS = 80_000_000 ether; // 8% Community & Stealth Holder Rewards (guarded)

    // Exact alpha = 0.40 virtual AMM curve scaled 1:1 to 100M LP seeder bonus tokens:
    // y(0) = 140M, y(target) = 40M -> y(0) - y(target) = 100M exact conservation.
    uint256 internal constant VIRTUAL_Y0 = 140_000_000 ether;
    uint256 internal constant VIRTUAL_Y_END = 40_000_000 ether;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant MAX_DAILY_POOL_DEPTH_BPS = 200; // 2.00% of live synced V2 pool reserve per 24h across ALL 800M TokenDock supply
    uint256 internal constant RECOUP_MULTIPLIER_BPS = 15_000; // 1.50x LP principal recoupment cap

    /// @notice Compute virtual token reserve y(raised) = (2 * target * VIRTUAL_Y0) / (2 * target + 5 * raised).
    function virtualTokenReserveAt(uint256 raised, uint256 targetRaise) internal pure returns (uint256) {
        if (targetRaise == 0 || raised == 0) return VIRTUAL_Y0;
        if (raised >= targetRaise) return VIRTUAL_Y_END;
        uint256 denom = 2 * targetRaise + 5 * raised;
        return mulDiv(2 * targetRaise, VIRTUAL_Y0, denom);
    }

    /// @notice Exact tokens allocated to a donor tranche advancing raise from `raisedBefore` to `raisedBefore + amount`.
    function curveTokensOut(
        uint256 raisedBefore,
        uint256 amount,
        uint256 targetRaise,
        uint256 alreadyAllocated
    ) internal pure returns (uint256 tokensOut) {
        if (amount == 0 || targetRaise == 0) return 0;
        uint256 raisedAfter = raisedBefore + amount;
        if (raisedAfter >= targetRaise) {
            return alreadyAllocated < CURVE_DONOR_TOKENS ? CURVE_DONOR_TOKENS - alreadyAllocated : 0;
        }
        uint256 yBefore = virtualTokenReserveAt(raisedBefore, targetRaise);
        uint256 yAfter = virtualTokenReserveAt(raisedAfter, targetRaise);
        tokensOut = yBefore > yAfter ? yBefore - yAfter : 0;
        if (alreadyAllocated + tokensOut > CURVE_DONOR_TOKENS) {
            tokensOut = CURVE_DONOR_TOKENS - alreadyAllocated;
        }
    }

    /// @notice Compute Liquidity-Guarded max global token release per epoch across ALL 800M TokenDock supply.
    ///         Scales proportionally if `epochDuration < 1 days` so the 24h rolling rate NEVER exceeds 2.00% of V2 Pool depth!
    function epochLiquidityCeiling(uint256 v2PoolTokenReserve, uint256 epochDuration) internal pure returns (uint256) {
        uint256 dailyCap = mulDiv(v2PoolTokenReserve, MAX_DAILY_POOL_DEPTH_BPS, BPS);
        if (epochDuration >= 1 days) return dailyCap;
        return mulDiv(dailyCap, epochDuration, 1 days);
    }

    /// @notice Unlocked fraction (in BPS, 0..10_000) combining continuous linear vesting and recoupment progress.
    function unlockedBps(
        uint256 elapsedSec,
        uint256 vestingDuration,
        uint256 angelAccrued,
        uint256 angelRecoupCap
    ) internal pure returns (uint256 bps) {
        uint256 timeBps = vestingDuration == 0
            ? BPS
            : elapsedSec >= vestingDuration
                ? BPS
                : mulDiv(elapsedSec, BPS, vestingDuration);

        uint256 recoupBps = angelRecoupCap == 0
            ? 0
            : angelAccrued >= angelRecoupCap
                ? BPS
                : mulDiv(angelAccrued, BPS, angelRecoupCap);

        bps = recoupBps > timeBps ? recoupBps : timeBps;
        if (bps > BPS) bps = BPS;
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
