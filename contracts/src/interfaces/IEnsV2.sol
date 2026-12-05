// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice The parts of an ENSv2 PermissionedRegistry (UserRegistry) the titles use.
/// Signatures from ensdomains/contracts-v2 (post-audit-2), checked against Sepolia on 5 December 2026.
interface IEnsRegistryV2 {
    /// @dev Needs root ROLE_REGISTRAR when the label is AVAILABLE (never registered or lapsed).
    function register(
        string calldata label,
        address owner,
        address registry,
        address resolver,
        uint256 roleBitmap,
        uint64 expiry
    ) external returns (uint256 tokenId);

    /// @dev Needs root ROLE_RENEW, also to revive a lapsed name. Can never reduce the expiry.
    function renew(uint256 anyId, uint64 newExpiry) external;

    function getExpiry(uint256 anyId) external view returns (uint64);
    function getOwner(uint256 anyId) external view returns (address);
    function getResolver(string calldata label) external view returns (address);
}

/// @notice The ENSv2 PermissionedResolver setters the titles use. Names are in DNS wire format.
interface IEnsResolverV2 {
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
}
