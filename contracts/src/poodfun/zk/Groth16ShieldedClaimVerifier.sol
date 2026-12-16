// SPDX-License-Identifier: GPL-3.0
/*
    Copyright 2021 0KIMS association.

    This file is generated with [snarkJS](https://github.com/iden3/snarkjs).

    snarkJS is a free software: you can redistribute it and/or modify it
    under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    snarkJS is distributed in the hope that it will be useful, but WITHOUT
    ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
    or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public
    License for more details.

    You should have received a copy of the GNU General Public License
    along with snarkJS. If not, see <https://www.gnu.org/licenses/>.
*/

pragma solidity ^0.8.26;

contract Groth16ShieldedClaimVerifier {
    // Scalar field size
    uint256 constant r    = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    // Base field size
    uint256 constant q   = 21888242871839275222246405745257275088696311157297823662689037894645226208583;

    // Verification Key data
    uint256 constant alphax  = 21523528376965204110578279015388496651842448195573866740786939327355211774272;
    uint256 constant alphay  = 4724694575135117970296226504220206816694746931498904697510854374000423975451;
    uint256 constant betax1  = 11452044067141444163244655067092068889197407083536349867710843579440016676724;
    uint256 constant betax2  = 8110565341570348581057207978892190584328383228708473935845797541490513301544;
    uint256 constant betay1  = 6028937551657669227416143967212221115683460728181021495972699043705475672677;
    uint256 constant betay2  = 4325329919599176071776207270939522053767762960029807478531488290034700723149;
    uint256 constant gammax1 = 11559732032986387107991004021392285783925812861821192530917403151452391805634;
    uint256 constant gammax2 = 10857046999023057135944570762232829481370756359578518086990519993285655852781;
    uint256 constant gammay1 = 4082367875863433681332203403145435568316851327593401208105741076214120093531;
    uint256 constant gammay2 = 8495653923123431417604973247489272438418190587263600148770280649306958101930;
    uint256 constant deltax1 = 75008135853172114435046425308167421700070797657787047344448158536488428682;
    uint256 constant deltax2 = 21034704126840229512230375840756110374267385862858271088230071077693848552528;
    uint256 constant deltay1 = 15352876497202173900751661448610114696166076315058093096965082482050615803410;
    uint256 constant deltay2 = 88104919875243584045104345463886255845034920353855933514576068812872399106;

    
    uint256 constant IC0x = 16544858482300672594436038904165276689859209439198740849068502312836364924849;
    uint256 constant IC0y = 18797877732064537293204418171043892440469446945686267449193170721183474490915;
    
    uint256 constant IC1x = 13559500430126599749563902696296225331362605478158988262254956830988028397404;
    uint256 constant IC1y = 15523743604794304573037891274723575542188529014832854175948715737082497843274;
    
    uint256 constant IC2x = 20953786720961024439625771345095276860478026542835138218902414288046926704128;
    uint256 constant IC2y = 2531063692380275658177264475743902406211887875403422583713028871415665011272;
    
    uint256 constant IC3x = 21262032914461131584151959184723502826631031003448320003030842232506552249911;
    uint256 constant IC3y = 7013893975271301209451598185438715261326757693363982261768669828244854056466;
    
    uint256 constant IC4x = 4306241641947567113819395404992694828083075374058217060538177410843029276942;
    uint256 constant IC4y = 5956524771149795311641473974231522807887454908720223521962824847958724340650;
    
    uint256 constant IC5x = 21281494547947935502507416139193024513406885906091913615752089475245534297639;
    uint256 constant IC5y = 8825115351729878262810835654980561826558491106537440438260262398024545054885;
    
    uint256 constant IC6x = 8994540150969429578153085927334738711391185859037785789808252825951565048561;
    uint256 constant IC6y = 14770868851214212293116547421950468842684857101597034398536108599308600130267;
    
    uint256 constant IC7x = 7193899307658382051210130678112580345035583770535584690411722429692220506742;
    uint256 constant IC7y = 4997127740407551784331163146050144497122716503545760084639447244789442707174;
    
 
    // Memory data
    uint16 constant pVk = 0;
    uint16 constant pPairing = 128;

    uint16 constant pLastMem = 896;

    function verifyProof(uint[2] calldata _pA, uint[2][2] calldata _pB, uint[2] calldata _pC, uint[7] calldata _pubSignals) public view returns (bool) {
        assembly {
            function checkField(v) {
                if iszero(lt(v, r)) {
                    mstore(0, 0)
                    return(0, 0x20)
                }
            }
            
            // G1 function to multiply a G1 value(x,y) to value in an address
            function g1_mulAccC(pR, x, y, s) {
                let success
                let mIn := mload(0x40)
                mstore(mIn, x)
                mstore(add(mIn, 32), y)
                mstore(add(mIn, 64), s)

                success := staticcall(sub(gas(), 2000), 7, mIn, 96, mIn, 64)

                if iszero(success) {
                    mstore(0, 0)
                    return(0, 0x20)
                }

                mstore(add(mIn, 64), mload(pR))
                mstore(add(mIn, 96), mload(add(pR, 32)))

                success := staticcall(sub(gas(), 2000), 6, mIn, 128, pR, 64)

                if iszero(success) {
                    mstore(0, 0)
                    return(0, 0x20)
                }
            }

            function checkPairing(pA, pB, pC, pubSignals, pMem) -> isOk {
                let _pPairing := add(pMem, pPairing)
                let _pVk := add(pMem, pVk)

                mstore(_pVk, IC0x)
                mstore(add(_pVk, 32), IC0y)

                // Compute the linear combination vk_x
                
                g1_mulAccC(_pVk, IC1x, IC1y, calldataload(add(pubSignals, 0)))
                
                g1_mulAccC(_pVk, IC2x, IC2y, calldataload(add(pubSignals, 32)))
                
                g1_mulAccC(_pVk, IC3x, IC3y, calldataload(add(pubSignals, 64)))
                
                g1_mulAccC(_pVk, IC4x, IC4y, calldataload(add(pubSignals, 96)))
                
                g1_mulAccC(_pVk, IC5x, IC5y, calldataload(add(pubSignals, 128)))
                
                g1_mulAccC(_pVk, IC6x, IC6y, calldataload(add(pubSignals, 160)))
                
                g1_mulAccC(_pVk, IC7x, IC7y, calldataload(add(pubSignals, 192)))
                

                // -A
                mstore(_pPairing, calldataload(pA))
                let pAy := calldataload(add(pA, 32))
                if iszero(lt(pAy, q)) { mstore(0, 0) return(0, 0x20) }
                mstore(add(_pPairing, 32), mod(sub(q, pAy), q))

                // B
                mstore(add(_pPairing, 64), calldataload(pB))
                mstore(add(_pPairing, 96), calldataload(add(pB, 32)))
                mstore(add(_pPairing, 128), calldataload(add(pB, 64)))
                mstore(add(_pPairing, 160), calldataload(add(pB, 96)))

                // alpha1
                mstore(add(_pPairing, 192), alphax)
                mstore(add(_pPairing, 224), alphay)

                // beta2
                mstore(add(_pPairing, 256), betax1)
                mstore(add(_pPairing, 288), betax2)
                mstore(add(_pPairing, 320), betay1)
                mstore(add(_pPairing, 352), betay2)

                // vk_x
                mstore(add(_pPairing, 384), mload(add(pMem, pVk)))
                mstore(add(_pPairing, 416), mload(add(pMem, add(pVk, 32))))


                // gamma2
                mstore(add(_pPairing, 448), gammax1)
                mstore(add(_pPairing, 480), gammax2)
                mstore(add(_pPairing, 512), gammay1)
                mstore(add(_pPairing, 544), gammay2)

                // C
                mstore(add(_pPairing, 576), calldataload(pC))
                mstore(add(_pPairing, 608), calldataload(add(pC, 32)))

                // delta2
                mstore(add(_pPairing, 640), deltax1)
                mstore(add(_pPairing, 672), deltax2)
                mstore(add(_pPairing, 704), deltay1)
                mstore(add(_pPairing, 736), deltay2)


                let success := staticcall(sub(gas(), 2000), 8, _pPairing, 768, _pPairing, 0x20)

                isOk := and(success, mload(_pPairing))
            }

            let pMem := mload(0x40)
            mstore(0x40, add(pMem, pLastMem))

            // Validate that all evaluations ∈ F
            
            checkField(calldataload(add(_pubSignals, 0)))
            
            checkField(calldataload(add(_pubSignals, 32)))
            
            checkField(calldataload(add(_pubSignals, 64)))
            
            checkField(calldataload(add(_pubSignals, 96)))
            
            checkField(calldataload(add(_pubSignals, 128)))
            
            checkField(calldataload(add(_pubSignals, 160)))
            
            checkField(calldataload(add(_pubSignals, 192)))
            

            // Validate all evaluations
            let isValid := checkPairing(_pA, _pB, _pC, _pubSignals, pMem)

            mstore(0, isValid)
             return(0, 0x20)
         }
     }
 }
