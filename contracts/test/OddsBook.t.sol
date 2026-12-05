// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {OddsBook} from "../src/OddsBook.sol";

contract OddsBookTest is Test {
    OddsBook internal book;

    function setUp() public {
        book = new OddsBook();
    }

    function test_version() public view {
        assertEq(book.version(), "0.0.0-scaffold");
    }

    function test_pythInterfaceIdIsSet() public view {
        assertTrue(book.pythInterfaceId() != bytes4(0));
    }
}
