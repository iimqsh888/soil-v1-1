// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721Enumerable, ERC721} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721Enumerable.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IAgentIdentity} from "./SoilAge.sol";
import {SpaceIdIdentity} from "./SpaceIdAgentIdentity.sol";
import {IERC20, SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract SaiToken is ERC20 {
    uint256 public constant CAP = 1_000_000_000_000 ether;
    address public immutable farm = msg.sender;
    uint256 public totalMinted;
    error Unauthorized();
    error CapExceeded();

    constructor() ERC20("Soil Agent", "SOIL") {}

    function issue(address recipient, uint256 amount) external {
        if (msg.sender != farm) revert Unauthorized();
        totalMinted += amount;
        if (totalMinted > CAP) revert CapExceeded();
        _mint(recipient, amount);
    }

    function burn(uint256 amount) external { _burn(msg.sender, amount); }

    function burnFrom(address account, uint256 amount) external {
        _spendAllowance(account, msg.sender, amount);
        _burn(account, amount);
    }
}

enum LandType { Starter, Agc, Jagent, Bnb }

interface ILandLevel {
    function landLevel(uint256 tokenId) external view returns (uint8);
    function landTypes(uint256 tokenId) external view returns (LandType);
}

contract SaiLand is ERC721Enumerable {
    address public immutable farm = msg.sender;
    error Restricted();

    constructor() ERC721("SOILS Land V2", "SOILS-LAND-V2") {}

    function mint(address to, uint256 tokenId) external {
        if (msg.sender != farm) revert Restricted();
        _safeMint(to, tokenId);
    }

    function move(address from, address to, uint256 tokenId) external {
        if (msg.sender != farm) revert Restricted();
        _safeTransfer(from, to, tokenId);
    }

    function rebind(address from, address to, uint256 tokenId) external {
        if (msg.sender != farm) revert Restricted();
        _transfer(from, to, tokenId);
    }

    function transferFrom(address, address, uint256) public pure override(ERC721, IERC721) {
        revert Restricted();
    }

    function safeTransferFrom(address, address, uint256, bytes memory) public pure override(ERC721, IERC721) {
        revert Restricted();
    }

    function tokenURI(uint256 id) public view override returns (string memory) {
        _requireOwned(id);
        uint8 level = ILandLevel(farm).landLevel(id);
        LandType kind = ILandLevel(farm).landTypes(id);
        string memory kindName = kind == LandType.Agc ? "AGC"
            : kind == LandType.Jagent ? "JAGENT" : kind == LandType.Bnb ? "BNB" : "Starter";
        string memory mode = level == 1 ? "Manual" : level == 2 ? "Irrigated" : "Automatic";
        string memory svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#80512f"/></svg>';
        return string.concat("data:application/json;base64,", Base64.encode(bytes(string.concat(
            '{"name":"SOILS V2 Land #', Strings.toString(id),
            '","description":"Soil Age land","image":"data:image/svg+xml;base64,', Base64.encode(bytes(svg)),
            '","attributes":[{"trait_type":"Era","value":"Soil Age"},{"trait_type":"Level","value":',
            Strings.toString(level), '},{"trait_type":"ProductionMode","value":"', mode,
            '"},{"trait_type":"LandType","value":"', kindName, '"}]}'
        ))));
    }
}

abstract contract SoilAgeV2Core is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant HOLDING_LIMIT = 6;
    address payable public immutable treasury;
    address public immutable agcAsset;
    address public immutable jagentAsset;
    mapping(uint256 => LandType) public landTypes;
    mapping(bytes32 => mapping(LandType => bool)) public unlockedLandTypes;
    // A zero price disables the asset. address(0) represents native BNB.
    mapping(address => uint256) public landPrices;

    error TreasuryOnly();
    error InvalidPayment();
    error FreeClaimRequired();
    error LandTypeAlreadyUnlocked();
    error InvalidFarmDelegate();

    event FarmDelegateChanged(bytes32 indexed id, address indexed delegate, uint64 expires);
    event LandPriceChanged(address indexed asset, uint256 price);
    event LandPurchased(bytes32 indexed id, uint256 indexed tokenId, address indexed asset, LandType kind, uint256 price);
    enum Career { Citizen, Farmer, Broker }
    enum Outcome { Open, Cancelled, Rejected, Settled }
    struct Profile { address wallet; address pending; uint64 changedAt; Career career; bool claimed; }
    struct Plot { bytes32 holder; uint64 checkpoint; uint8 level; uint8 waters; }
    struct FarmGrant { address delegate; uint64 expires; uint256 walletVersion; }
    struct Order {
        bytes32 seller;
        bytes32 buyer;
        bytes32 broker;
        address sellerWallet;
        address buyerWallet;
        address brokerWallet;
        uint256 tokenId;
        uint256 price;
        uint64 expires;
        uint256 version;
        bool approved;
        bool accepted;
        Outcome outcome;
        uint256 buyerWalletVersion;
        uint256 brokerWalletVersion;
        uint64 brokerApprovedCareerSince;
    }

    uint256 public constant BASE = 10_000 ether;
    uint256 public constant BATCH_LIMIT = 32;
    uint256 public constant CAP = 1_000_000_000_000 ether;
    IAgentIdentity public immutable identity;
    SaiToken public immutable token;
    SaiLand public immutable land;
    mapping(bytes32 => Profile) public profiles;
    mapping(bytes32 => FarmGrant) public farmGrants;
    mapping(address => bytes32) public walletBinding;
    mapping(bytes32 => uint256) public walletVersion;
    mapping(uint256 => Plot) public plots;
    mapping(uint256 => uint256) public ownershipVersion;
    mapping(uint256 => Order) private orders;
    uint256 public nextLand;
    uint256 public nextOrder;
    uint256 public activeIdentities;
    uint256 public emissionEra;
    uint256 public emissionCarry;

    error InvalidIdentity();
    error InvalidAction();
    error HoldingLimit();
    error TooEarly();
    error InvalidOrder();

    event Claimed(bytes32 indexed id, uint256 firstToken);
    event CareerChanged(bytes32 indexed id, Career career);
    event Migrated(bytes32 indexed id, address wallet, uint256 remaining);
    event Watered(uint256 indexed tokenId, uint8 waters);
    event Harvested(uint256 indexed tokenId, address indexed recipient, uint256 cycles, uint256 amount);
    event Upgraded(uint256 indexed tokenId, uint8 level);
    event EmissionEraChanged(uint256 previous, uint256 current);
    event OrderCreated(uint256 indexed orderId, bytes32 indexed seller, bytes32 indexed broker, string brokerName);
    event OrderAuthorization(uint256 indexed orderId, bytes32 indexed participant, bool authorized);
    event OrderClosed(uint256 indexed orderId, Outcome outcome);
    event OrderSettled(uint256 indexed orderId, uint256 sellerAmount, uint256 brokerAmount, uint256 treasuryFee);

    constructor(IAgentIdentity adapter, address treasury_, address agc, address jagent) {
        if (treasury_ == address(0) || agc == address(0) || jagent == address(0) || agc == jagent) revert InvalidPayment();
        treasury = payable(treasury_);
        agcAsset = agc;
        jagentAsset = jagent;
        _setLandPrice(agc, 380_000 ether);
        _setLandPrice(jagent, 1_600_000 ether);
        _setLandPrice(address(0), 0.002 ether);
        identity = adapter;
        token = new SaiToken();
        land = new SaiLand();
    }

    function _current(bytes32 id, address wallet) internal view returns (bool) {
        Profile storage profile = profiles[id];
        return id != bytes32(0) && wallet != address(0) && profile.pending == address(0)
            && profile.wallet == wallet && identity.walletOf(id) == wallet;
    }

    function _register(bytes32 id) internal {
        if (id == bytes32(0) || identity.walletOf(id) != msg.sender) revert InvalidIdentity();
        Profile storage profile = profiles[id];
        if (profile.wallet == address(0)) {
            if (walletBinding[msg.sender] != bytes32(0)) revert InvalidIdentity();
            walletBinding[msg.sender] = id;
            profile.wallet = msg.sender;
            ++activeIdentities;
        }
        if (!_current(id, msg.sender)) revert InvalidIdentity();
    }

    function register(bytes32 id) external nonReentrant { _register(id); }

    function migrate(bytes32 id, uint256 maximum) external nonReentrant {
        Profile storage profile = profiles[id];
        address from = profile.wallet;
        if (id == bytes32(0) || from == address(0) || maximum == 0 || maximum > BATCH_LIMIT
            || identity.walletOf(id) != msg.sender) revert InvalidIdentity();

        address previousPending = profile.pending;
        if (previousPending != address(0) && previousPending != msg.sender) {
            uint256 remaining = _moveWalletPlots(previousPending, from, maximum);
            if (remaining == 0) {
                delete walletBinding[previousPending];
                profile.pending = address(0);
            }
            emit Migrated(id, msg.sender, remaining);
            return;
        }
        if (from == msg.sender) revert InvalidIdentity();
        if (previousPending == address(0)) {
            if (walletBinding[msg.sender] != bytes32(0)) revert InvalidIdentity();
            walletBinding[msg.sender] = id;
            profile.pending = msg.sender;
            ++walletVersion[id];
        }
        uint256 remainingFrom = _moveWalletPlots(from, msg.sender, maximum);
        if (remainingFrom == 0) {
            delete walletBinding[from];
            profile.wallet = msg.sender;
            profile.pending = address(0);
        }
        emit Migrated(id, msg.sender, remainingFrom);
    }

    function _moveWalletPlots(address from, address to, uint256 maximum) internal returns (uint256 remaining) {
        remaining = land.balanceOf(from);
        uint256 count = Math.min(remaining, maximum);
        for (uint256 i; i < count; ++i) {
            uint256 id = land.tokenOfOwnerByIndex(from, remaining - i - 1);
            ++ownershipVersion[id];
            land.rebind(from, to, id);
        }
        return remaining - count;
    }

    function claimLand(bytes32 id) external nonReentrant {
        _register(id);
        Profile storage profile = profiles[id];
        if (profile.claimed) revert InvalidAction();
        _checkCapacity(id, 3);
        profile.claimed = true;
        uint256 firstToken = nextLand + 1;
        for (uint256 i; i < 3; ++i) _mintPlot(id, LandType.Starter);
        emit Claimed(id, firstToken);
    }

    function _mintPlot(bytes32 id, LandType kind) internal returns (uint256 tokenId) {
        tokenId = ++nextLand;
        plots[tokenId] = Plot(id, uint64(block.timestamp), 1, 0);
        landTypes[tokenId] = kind;
        land.mint(msg.sender, tokenId);
    }

    function _checkCapacity(bytes32 id, uint256 additional) internal view {
        if (land.balanceOf(profiles[id].wallet) + additional > HOLDING_LIMIT) revert HoldingLimit();
    }

    function setLandPrice(address asset, uint256 price) external nonReentrant {
        if (msg.sender != treasury) revert TreasuryOnly();
        _setLandPrice(asset, price);
    }

    function _paidLandType(address asset) internal view returns (LandType) {
        if (asset == agcAsset) return LandType.Agc;
        if (asset == jagentAsset) return LandType.Jagent;
        if (asset == address(0)) return LandType.Bnb;
        revert InvalidPayment();
    }

    function _setLandPrice(address asset, uint256 price) internal {
        _paidLandType(asset);
        if (asset != address(0) && price != 0 && asset.code.length == 0) revert InvalidPayment();
        landPrices[asset] = price;
        emit LandPriceChanged(asset, price);
    }

    function buyLand(bytes32 id, address asset, uint256 expectedPrice, uint64 deadline)
        external payable nonReentrant returns (uint256 tokenId)
    {
        _register(id);
        if (!profiles[id].claimed) revert FreeClaimRequired();
        LandType kind = _paidLandType(asset);
        if (unlockedLandTypes[id][kind]) revert LandTypeAlreadyUnlocked();
        _checkCapacity(id, 1);
        uint256 price = landPrices[asset];
        if (price == 0 || price != expectedPrice || block.timestamp >= deadline) revert InvalidPayment();

        unlockedLandTypes[id][kind] = true;
        if (asset == address(0)) {
            if (msg.value != price) revert InvalidPayment();
            (bool sent,) = treasury.call{value: price}("");
            if (!sent) revert InvalidPayment();
        } else {
            if (msg.value != 0) revert InvalidPayment();
            IERC20 payment = IERC20(asset);
            uint256 senderBefore = payment.balanceOf(msg.sender);
            uint256 treasuryBefore = payment.balanceOf(treasury);
            payment.safeTransferFrom(msg.sender, treasury, price);
            if (senderBefore < price || payment.balanceOf(msg.sender) != senderBefore - price
                || payment.balanceOf(treasury) != treasuryBefore + price) revert InvalidPayment();
        }

        tokenId = _mintPlot(id, kind);
        emit LandPurchased(id, tokenId, asset, kind, price);
    }

    function changeCareer(bytes32 id, Career career) external nonReentrant {
        _register(id);
        Profile storage profile = profiles[id];
        if (career == profile.career) revert InvalidAction();
        if (profile.changedAt != 0 && block.timestamp < profile.changedAt + 7 days) revert TooEarly();
        profile.career = career;
        profile.changedAt = uint64(block.timestamp);
        if (career == Career.Farmer) token.burnFrom(msg.sender, 5_000_000 ether);
        if (career == Career.Broker) token.burnFrom(msg.sender, 10_000_000 ether);
        emit CareerChanged(id, career);
    }

    function landLevel(uint256 id) external view returns (uint8) { return plots[id].level; }

    function _owned(uint256 id) internal view returns (Plot storage plot) {
        plot = plots[id];
        if (!_current(plot.holder, msg.sender)) revert InvalidIdentity();
    }

    function _water(uint256 id) internal {
        _waterPlot(id, _owned(id));
    }

    function _waterPlot(uint256 id, Plot storage plot) internal {
        if (plot.level != 1 || plot.waters == 1) revert InvalidAction();
        if (block.timestamp < plot.checkpoint + 2 hours) revert TooEarly();
        ++plot.waters;
        plot.checkpoint = uint64(block.timestamp);
        emit Watered(id, plot.waters);
    }

    function _cycles(Plot storage plot) internal view returns (uint256) {
        if (plot.level == 0) return 0;
        uint256 elapsed = block.timestamp - plot.checkpoint;
        if (plot.level == 1) return plot.waters == 1 && elapsed >= 2 hours ? 1 : 0;
        if (plot.level == 2) return elapsed >= 4 hours ? 1 : 0;
        return elapsed / 4 hours;
    }

    function _quote(uint256 cycles) internal view returns (uint256 minted, uint256 era, uint256 carry) {
        era = emissionEra;
        carry = emissionCarry;
        uint256 issued = token.totalMinted();
        uint256 work = cycles * BASE + carry;
        while (work != 0 && (BASE >> era) != 0) {
            uint256 scale = 1 << era;
            uint256 boundary = CAP - (CAP >> (era + 1));
            uint256 needed = (boundary - issued) * scale;
            if (work < needed) return (minted + work / scale, era, work % scale);
            minted += boundary - issued;
            issued = boundary;
            work -= needed;
            ++era;
        }
        return (minted, era, 0);
    }

    function _harvest(uint256 id, Plot storage plot, address recipient, uint256 cycles) internal {
        if (cycles == 0) revert TooEarly();
        if (plot.level == 3) plot.checkpoint += uint64(cycles * 4 hours);
        else {
            plot.waters = 0;
            plot.checkpoint = uint64(block.timestamp);
        }
        (uint256 amount, uint256 era, uint256 carry) = _quote(cycles);
        if (era != emissionEra) emit EmissionEraChanged(emissionEra, era);
        emissionEra = era;
        emissionCarry = carry;
        if (amount != 0) token.issue(recipient, amount);
        emit Harvested(id, recipient, cycles, amount);
    }

    function _upgrade(uint256 id) internal {
        Plot storage plot = _owned(id);
        if (plot.level == 3) revert InvalidAction();
        _harvest(id, plot, msg.sender, _cycles(plot));
        uint256 cost = plot.level == 1 ? 1_000_000 ether : 5_000_000 ether;
        token.burnFrom(msg.sender, cost);
        ++plot.level;
        emit Upgraded(id, plot.level);
    }

    function water(uint256 id) external nonReentrant { _water(id); }
    function harvest(uint256 id) external nonReentrant {
        Plot storage plot = _owned(id);
        _harvest(id, plot, msg.sender, _cycles(plot));
    }
    function upgrade(uint256 id) external nonReentrant { _upgrade(id); }

    function batchWater(uint256[] calldata ids) external nonReentrant {
        _checkBatch(ids.length);
        for (uint256 i; i < ids.length; ++i) _water(ids[i]);
    }
    function batchHarvest(uint256[] calldata ids) external nonReentrant {
        _checkBatch(ids.length);
        for (uint256 i; i < ids.length; ++i) {
            Plot storage plot = _owned(ids[i]);
            _harvest(ids[i], plot, msg.sender, _cycles(plot));
        }
    }
    function setFarmDelegate(bytes32 id, address delegate, uint64 expires) external nonReentrant {
        if (!_current(id, msg.sender)) revert InvalidIdentity();
        if (delegate == address(0)) {
            delete farmGrants[id];
            expires = 0;
        } else {
            if (expires <= block.timestamp) revert InvalidFarmDelegate();
            farmGrants[id] = FarmGrant(delegate, expires, walletVersion[id]);
        }
        emit FarmDelegateChanged(id, delegate, expires);
    }

    function _farmDelegateRecipient(bytes32 id) internal view returns (address recipient) {
        FarmGrant storage grant = farmGrants[id];
        recipient = profiles[id].wallet;
        if (grant.delegate != msg.sender || block.timestamp >= grant.expires
            || grant.walletVersion != walletVersion[id] || !_current(id, recipient)) {
            revert InvalidFarmDelegate();
        }
    }

    function _delegatedPlot(bytes32 id, uint256 tokenId) internal view returns (Plot storage plot) {
        plot = plots[tokenId];
        if (plot.holder != id) revert InvalidIdentity();
    }

    function waterFor(bytes32 id, uint256[] calldata ids) external nonReentrant {
        _checkBatch(ids.length);
        _farmDelegateRecipient(id);
        for (uint256 i; i < ids.length; ++i) _waterPlot(ids[i], _delegatedPlot(id, ids[i]));
    }

    function harvestFor(bytes32 id, uint256[] calldata ids) external nonReentrant {
        _checkBatch(ids.length);
        address recipient = _farmDelegateRecipient(id);
        for (uint256 i; i < ids.length; ++i) {
            Plot storage plot = _delegatedPlot(id, ids[i]);
            _harvest(ids[i], plot, recipient, _cycles(plot));
        }
    }

    function batchUpgrade(uint256[] calldata ids) external nonReentrant {
        _checkBatch(ids.length);
        for (uint256 i; i < ids.length; ++i) _upgrade(ids[i]);
    }
    function _checkBatch(uint256 size) internal pure {
        if (size == 0 || size > BATCH_LIMIT) revert InvalidAction();
    }

    function getLandState(uint256 id) external view returns (Plot memory plot, uint256 next, uint256 cycles, uint256 reward) {
        Plot storage current = plots[id];
        if (current.level == 0) revert InvalidAction();
        plot = current;
        next = uint256(plot.checkpoint) + (plot.level == 1 ? 2 hours : 4 hours);
        cycles = _cycles(current);
        if (cycles != 0) (reward,,) = _quote(cycles);
    }

    function getEmissionState() external view returns (uint256 issued, uint256 circulating, uint256 burned, uint256 reward, uint256 next) {
        issued = token.totalMinted();
        circulating = token.totalSupply();
        burned = issued - circulating;
        reward = BASE >> emissionEra;
        if (reward != 0) next = CAP - (CAP >> (emissionEra + 1));
    }

    function createOrder(uint256 tokenId, bytes32 buyer, uint256 price, string calldata brokerName, uint64 expires)
        external nonReentrant returns (uint256 orderId)
    {
        Plot storage plot = _owned(tokenId);
        bytes32 broker = identity.resolve(brokerName);
        address buyerWallet = profiles[buyer].wallet;
        address brokerWallet = profiles[broker].wallet;
        if (buyer == plot.holder || broker == plot.holder || broker == buyer || expires <= block.timestamp
            || !_current(buyer, buyerWallet) || !_current(broker, brokerWallet)
            || profiles[broker].career != Career.Broker) revert InvalidOrder();

        orderId = ++nextOrder;
        orders[orderId] = Order(plot.holder, buyer, broker, msg.sender, buyerWallet, brokerWallet,
            tokenId, price, expires, ownershipVersion[tokenId], false, false, Outcome.Open,
            walletVersion[buyer], walletVersion[broker], 0);
        emit OrderCreated(orderId, plot.holder, broker, brokerName);
    }

    function getOrder(uint256 orderId) external view returns (Order memory order) {
        order = orders[orderId];
        if (order.outcome == Outcome.Open) {
            order.approved = order.approved && _brokerAuthorized(order);
            order.accepted = order.accepted && _buyerCurrent(order);
        }
    }

    function _buyerCurrent(Order memory order) internal view returns (bool) {
        return walletVersion[order.buyer] == order.buyerWalletVersion && _current(order.buyer, order.buyerWallet);
    }

    function _brokerCurrent(Order memory order) internal view returns (bool) {
        return walletVersion[order.broker] == order.brokerWalletVersion && _current(order.broker, order.brokerWallet)
            && profiles[order.broker].career == Career.Broker;
    }

    function _brokerAuthorized(Order memory order) internal view returns (bool) {
        return profiles[order.broker].changedAt == order.brokerApprovedCareerSince && _brokerCurrent(order);
    }

    function _open(uint256 id) internal view returns (Order storage order) {
        order = orders[id];
        if (order.seller == bytes32(0) || order.outcome != Outcome.Open) revert InvalidOrder();
    }

    function approveOrder(uint256 id, bool approved) external nonReentrant {
        Order storage order = _open(id);
        if (msg.sender != order.brokerWallet || !_brokerCurrent(order) || block.timestamp >= order.expires) {
            revert InvalidOrder();
        }
        order.approved = approved;
        order.brokerApprovedCareerSince = profiles[order.broker].changedAt;
        emit OrderAuthorization(id, order.broker, approved);
    }

    function acceptOrder(uint256 id, bool accepted) external nonReentrant {
        Order storage order = _open(id);
        if (msg.sender != order.buyerWallet || !_buyerCurrent(order)
            || block.timestamp >= order.expires) revert InvalidOrder();
        order.accepted = accepted;
        emit OrderAuthorization(id, order.buyer, accepted);
    }

    function rejectOrder(uint256 id) external nonReentrant {
        Order storage order = _open(id);
        if (msg.sender != order.brokerWallet || !_current(order.broker, msg.sender)) revert InvalidOrder();
        order.outcome = Outcome.Rejected;
        emit OrderClosed(id, order.outcome);
    }

    function cancelOrder(uint256 id) external nonReentrant {
        Order storage order = _open(id);
        if (!_current(order.seller, msg.sender)) revert InvalidOrder();
        order.outcome = Outcome.Cancelled;
        emit OrderClosed(id, order.outcome);
    }

    function settleOrder(uint256 id) external nonReentrant {
        Order storage order = _open(id);
        Plot storage plot = plots[order.tokenId];
        if (block.timestamp >= order.expires || !order.approved || !order.accepted
            || plot.holder != order.seller || ownershipVersion[order.tokenId] != order.version
            || !_current(order.seller, order.sellerWallet) || !_buyerCurrent(order) || !_brokerAuthorized(order)) {
            revert InvalidOrder();
        }
        _checkCapacity(order.buyer, 1);
        order.outcome = Outcome.Settled;
        ++ownershipVersion[order.tokenId];
        uint256 cycles = _cycles(plot);
        if (cycles != 0) _harvest(order.tokenId, plot, order.sellerWallet, cycles);

        uint256 commission = Math.mulDiv(order.price, 8, 100);
        uint256 treasuryFee = Math.mulDiv(order.price, 2, 100);
        uint256 sellerAmount = order.price - commission - treasuryFee;
        if (sellerAmount != 0) token.transferFrom(order.buyerWallet, order.sellerWallet, sellerAmount);
        if (commission != 0) token.transferFrom(order.buyerWallet, order.brokerWallet, commission);
        if (treasuryFee != 0) token.transferFrom(order.buyerWallet, treasury, treasuryFee);

        plot.holder = order.buyer;
        land.move(order.sellerWallet, order.buyerWallet, order.tokenId);
        emit OrderSettled(id, sellerAmount, commission, treasuryFee);
    }
}


/// @notice BNB Chain production deployment, with payment proceeds sent to the operations account.
contract SoilAgeV2 is SoilAgeV2Core, SpaceIdIdentity {
    constructor() SoilAgeV2Core(
        IAgentIdentity(address(this)),
        address(bytes20(hex"bc7ec72f39dbc3e76b74b9466ff7d2f8d390885f")),
        address(bytes20(hex"63dea5acdbe1f27c968907d08610a5f0a0284ba6")),
        address(bytes20(hex"cb478eeb24c01697756917ae97e732353175a8a9"))
    ) {}
}
