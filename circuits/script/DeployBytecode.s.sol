// SPDX-License-Identifier: Apache-2.0
pragma solidity >=0.8.21;

/// The cheatcodes this script uses, declared here so the project needs no
/// forge-std checkout. The address is Foundry's fixed cheatcode address.
interface Vm {
    function envUint(string calldata name) external view returns (uint256);
    function envBytes(string calldata name) external view returns (bytes memory);
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

/// Sends one contract-creation transaction whose init code is DEPLOY_BYTECODE.
///
/// scripts/deploy-verifier.sh compiles the verifier source, fills the library
/// link placeholders itself, and passes the finished init code here, so one
/// script serves ZKTranscriptLib, RelationsLib and every HonkVerifier. The key
/// is read from PRIVATE_KEY in the environment, never from the command line,
/// where a process listing shows it.
contract DeployBytecode {
    bool public IS_SCRIPT = true;
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external {
        bytes memory code = vm.envBytes("DEPLOY_BYTECODE");
        require(code.length > 0, "DEPLOY_BYTECODE is empty");
        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        address deployed;
        assembly {
            deployed := create(0, add(code, 0x20), mload(code))
        }
        vm.stopBroadcast();
        require(deployed != address(0), "contract creation failed");
    }
}
