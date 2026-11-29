// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import {PandexToken} from "./PandexToken.sol";
import {IPandexMigrator} from "./IPandexMigrator.sol";

interface IRewardTokenFactory {
    function create(string calldata, string calldata, uint256, address, uint256, address) external returns (address);
}

interface IPandexRewards {
    function isAllowed(address rewardToken) external view returns (bool);
    function deposit(address token) external payable;
}

interface IRewardToken {
    function exclude(address account) external;
    function distributeTRX() external payable;
    function openTransfers() external;
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
}

/// @title PandexLaunchpad
/// @notice One contract holds every bonding curve (TRX-priced, constant product with virtual reserves).
///         Being a single contract lets the deployer sponsor users' Energy through TRON's energy sharing.
/// @dev Security model:
///      - No admin function can move user funds, change a live curve, or stop trading.
///      - Owner powers: pause NEW launches only; set the migrator ONCE; transfer ownership.
///      - Fees are pull/distribute based, TRX transfers happen after state updates, all mutating
///        entry points are nonReentrant.
///      Creator fee routing (chosen at launch, immutable): up to 3 recipient wallets plus an optional
///      buyback-and-burn share and an optional holder-rewards share (paid in TRX or an allowlisted reward
///      token, claimed by holders above a minimum balance). Trades only add to one per-token pot (cheap);
///      anyone can trigger distribution.
contract PandexLaunchpad {
    // ---------------------------------------------------------------- constants (fixed at deploy)
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000e18;
    uint256 public constant CURVE_SUPPLY = 800_000_000e18; // sold on the curve
    uint256 public constant POOL_SUPPLY = TOTAL_SUPPLY - CURVE_SUPPLY; // goes to the DEX at graduation
    uint256 public constant MAX_RECIPIENTS = 3;
    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;
    uint256 private constant BPS = 10_000;

    uint256 public immutable virtualTrx;   // initial virtual TRX reserve (sun)
    uint256 public immutable virtualToken; // initial virtual token reserve
    uint256 public immutable feeBps;       // total trade fee, e.g. 100 = 1%
    uint256 public immutable creatorBps;   // creator share of each trade, in bps of the trade
    uint256 public immutable createFee;    // flat TRX fee to launch (sun)
    uint256 public immutable migrationFee; // flat TRX fee taken at graduation (sun)
    address public immutable treasury;     // protocol fees (multisig)
    IRewardTokenFactory public immutable rewardTokenFactory;
    IPandexRewards public immutable rewardsVault;

    // ---------------------------------------------------------------- state
    struct Curve {
        uint128 vTrx;    // virtual TRX reserve
        uint128 vToken;  // virtual token reserve
        uint128 realTrx; // TRX actually held for this curve
        uint128 sold;    // tokens sold on the curve
        address creator;
        bool complete;   // curve filled; trading closed, ready to graduate
        bool migrated;
        bytes32 metadataHash; // keccak256 of the off-chain metadata document (image, socials, description)
    }

    /// @notice Where a token's creator fees go. bps are shares of the creator pot;
    ///         sum(bps) + burnBps + holderBps == 10_000.
    struct FeeConfig {
        address[3] recipients;
        uint16[3] bps;
        uint16 burnBps;
        uint16 holderBps;
    }

    mapping(address => Curve) public curves;
    mapping(address => FeeConfig) internal _feeConfig;
    mapping(address => uint256) public creatorPot; // per token, undistributed creator fees
    mapping(address => uint256) public burnReserve; // per token, burn share waiting for graduation
    mapping(address => uint256) public owed;        // TRX that could not be pushed to a recipient
    mapping(address => address) public rewardTokenOf; // reward-type tokens: token => reward token (TRX = address(1) marker)
    mapping(address => bool) public isRewardToken;
    uint256 public protocolFees;
    uint256 public tokenCount;

    address public owner;
    address public migrator; // settable once
    bool public creationPaused;
    uint256 private _lock = 1;

    // ---------------------------------------------------------------- events
    event TokenCreated(address indexed token, address indexed creator, string name, string symbol, bytes32 metadataHash);
    event FeeConfigSet(address indexed token, address[3] recipients, uint16[3] bps, uint16 burnBps);
    event HolderRewardsSet(address indexed token, uint16 holderBps, address rewardToken, uint256 minHolderBalance);
    event HolderRewardsFunded(address indexed token, uint256 trx);
    event Trade(
        address indexed token,
        address indexed trader,
        bool isBuy,
        uint256 trxAmount,   // TRX in (buy, incl. fee) or out (sell, after fee)
        uint256 tokenAmount,
        uint256 fee,
        uint256 vTrx,        // reserves after the trade (for price/candles)
        uint256 vToken
    );
    event CurveComplete(address indexed token);
    event Migrated(address indexed token, address pool, uint256 trxAmount, uint256 tokenAmount);
    event CreatorFeesDistributed(address indexed token, uint256 toRecipients, uint256 toBurn);
    event CreatorFeePaid(address indexed token, address indexed recipient, uint256 amount);
    event BuybackBurn(address indexed token, uint256 trxSpent, uint256 tokensBurned);
    event Withdrawn(address indexed recipient, uint256 amount);
    event ProtocolFeesClaimed(uint256 amount);
    event MigratorSet(address migrator);
    event CreationPaused(bool paused);
    event OwnershipTransferred(address indexed from, address indexed to);

    // ---------------------------------------------------------------- modifiers
    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "owner");
        _;
    }

    modifier beforeDeadline(uint256 deadline) {
        require(block.timestamp <= deadline, "expired");
        _;
    }

    constructor(
        address treasury_,
        uint256 virtualTrx_,
        uint256 virtualToken_,
        uint256 feeBps_,
        uint256 creatorBps_,
        uint256 createFee_,
        uint256 migrationFee_,
        address rewardTokenFactory_,
        address rewardsVault_
    ) {
        require(treasury_ != address(0), "treasury");
        require(feeBps_ > 0 && feeBps_ <= 500 && creatorBps_ <= feeBps_, "fees");
        require(virtualToken_ > CURVE_SUPPLY && virtualTrx_ > 0, "reserves");
        treasury = treasury_;
        virtualTrx = virtualTrx_;
        virtualToken = virtualToken_;
        feeBps = feeBps_;
        creatorBps = creatorBps_;
        createFee = createFee_;
        migrationFee = migrationFee_;
        rewardTokenFactory = IRewardTokenFactory(rewardTokenFactory_);
        rewardsVault = IPandexRewards(rewardsVault_);
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    // ---------------------------------------------------------------- launch
    /// @notice Create a token and optionally make the first buy in the same transaction.
    /// @param metadataHash keccak256 of the metadata document uploaded to the Pandex backend.
    /// @param recipients   creator fee recipients (0-3). Empty = 100% to msg.sender.
    /// @param recipientBps share of the creator fees for each recipient (bps).
    /// @param burnBps      share of the creator fees used to buy back and burn the token.
    /// @param holderBps    share of the creator fees paid to holders (0 = standard token without rewards).
    /// @param rewardToken  what holders are paid in: address(0) = TRX, otherwise an allowlisted token.
    /// @param minHolderBalance minimum token balance (18 decimals) to earn rewards.
    function createToken(
        string calldata name_,
        string calldata symbol_,
        bytes32 metadataHash,
        address[] calldata recipients,
        uint16[] calldata recipientBps,
        uint16 burnBps,
        uint16 holderBps,
        address rewardToken,
        uint256 minHolderBalance,
        uint256 minTokensOut,
        uint256 deadline
    ) external payable nonReentrant beforeDeadline(deadline) returns (address token, uint256 bought) {
        require(!creationPaused, "paused");
        require(msg.value >= createFee, "create fee");
        FeeConfig memory fc = _validateFeeConfig(recipients, recipientBps, burnBps, holderBps);
        if (holderBps > 0) {
            require(address(rewardTokenFactory) != address(0) && rewardsVault.isAllowed(rewardToken), "reward token");
            require(minHolderBalance <= TOTAL_SUPPLY / 100, "min balance"); // at most 1% of supply
        }
        token = _launch(name_, symbol_, metadataHash, fc, rewardToken, minHolderBalance);

        uint256 rest = msg.value - createFee;
        if (rest > 0) {
            uint256 refund;
            (bought, refund) = _buy(token, rest, minTokensOut);
            if (refund > 0) _sendTrx(msg.sender, refund);
        }
    }

    // ---------------------------------------------------------------- trading
    /// @notice Buy with all attached TRX. If the curve fills, the unused TRX is refunded.
    function buy(address token, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        beforeDeadline(deadline)
        returns (uint256 tokensOut)
    {
        uint256 refund;
        (tokensOut, refund) = _buy(token, msg.value, minTokensOut);
        if (refund > 0) _sendTrx(msg.sender, refund);
    }

    /// @notice Sell tokens back to the curve. No approve needed: the launchpad pulls from msg.sender only.
    function sell(address token, uint256 tokenAmount, uint256 minTrxOut, uint256 deadline)
        external
        nonReentrant
        beforeDeadline(deadline)
        returns (uint256 trxOut)
    {
        Curve storage c = curves[token];
        require(c.creator != address(0), "unknown token");
        require(!c.complete, "curve complete");
        require(tokenAmount > 0 && tokenAmount <= c.sold, "amount");

        uint256 vT = c.vTrx;
        uint256 vK = c.vToken;
        uint256 gross = (vT * tokenAmount) / (vK + tokenAmount);
        require(gross <= c.realTrx, "liquidity");
        uint256 fee = (gross * feeBps) / BPS;
        trxOut = gross - fee;
        require(trxOut >= minTrxOut, "slippage");

        c.vTrx = uint128(vT - gross);
        c.vToken = uint128(vK + tokenAmount);
        c.realTrx -= uint128(gross);
        c.sold -= uint128(tokenAmount);
        _accrueFee(token, fee);

        require(PandexToken(token).transferFrom(msg.sender, address(this), tokenAmount), "pull");
        emit Trade(token, msg.sender, false, trxOut, tokenAmount, fee, c.vTrx, c.vToken);
        _sendTrx(msg.sender, trxOut);
    }

    // ---------------------------------------------------------------- graduation
    /// @notice Anyone can graduate a completed curve. Sends raised TRX (minus migration fee, plus any
    ///         unspent burn share, which deepens liquidity) and the reserved tokens to the migrator.
    function graduate(address token) external nonReentrant returns (address pool) {
        Curve storage c = curves[token];
        require(c.complete && !c.migrated, "not ready");
        address m = migrator;
        require(m != address(0), "no migrator");
        c.migrated = true;

        uint256 trxAmount = c.realTrx;
        uint256 mFee = migrationFee < trxAmount ? migrationFee : 0;
        trxAmount -= mFee;
        protocolFees += mFee;
        c.realTrx = 0;
        trxAmount += burnReserve[token];
        burnReserve[token] = 0;

        bool rewards = isRewardToken[token];
        PandexToken(token).openTransfers();
        if (rewards) IRewardToken(token).exclude(m);
        require(PandexToken(token).transfer(m, POOL_SUPPLY), "token to migrator");
        pool = IPandexMigrator(m).migrate{value: trxAmount}(token, c.creator, POOL_SUPPLY);
        if (rewards) IRewardToken(token).exclude(pool);
        emit Migrated(token, pool, trxAmount, POOL_SUPPLY);
    }

    // ---------------------------------------------------------------- creator fees
    /// @notice Anyone can distribute a token's creator fees according to its immutable fee config.
    ///         Burn share: while the curve is live it buys tokens and sends them to the burn address;
    ///         once complete it is held and added to the DEX liquidity at graduation; after graduation
    ///         it is paid to the wallet recipients instead.
    function distributeCreatorFees(address token) external nonReentrant {
        Curve storage c = curves[token];
        require(c.creator != address(0), "unknown token");
        uint256 pot = creatorPot[token];
        require(pot > 0, "nothing");
        creatorPot[token] = 0;
        FeeConfig memory fc = _feeConfig[token];

        // Holder rewards first (TRX straight into the token for claiming, or to the vault for conversion).
        uint256 toHolders = (pot * fc.holderBps) / BPS;
        if (toHolders > 0) {
            if (rewardTokenOf[token] == address(1)) IRewardToken(token).distributeTRX{value: toHolders}();
            else rewardsVault.deposit{value: toHolders}(token);
            emit HolderRewardsFunded(token, toHolders);
        }
        // After graduation there is no curve to buy back on: the burn share goes to the wallets.
        uint256 toBurn = c.migrated ? 0 : (pot * fc.burnBps) / BPS;
        uint256 toWallets = pot - toHolders - toBurn;

        if (toBurn > 0) {
            if (c.complete) burnReserve[token] += toBurn; // added to DEX liquidity at graduation
            else _buybackBurn(token, toBurn);
        }

        if (toWallets > 0) {
            uint256 walletBps = BPS - fc.burnBps - fc.holderBps; // sum of recipient bps
            if (walletBps == 0) {
                _payOrOwe(token, c.creator, toWallets); // 100%-burn token after graduation
            } else {
                uint256 paid;
                for (uint256 i = 0; i < MAX_RECIPIENTS; i++) {
                    address r = fc.recipients[i];
                    if (r == address(0)) break;
                    bool last = i + 1 == MAX_RECIPIENTS || fc.recipients[i + 1] == address(0);
                    uint256 amt = last ? toWallets - paid : (toWallets * fc.bps[i]) / walletBps;
                    paid += amt;
                    _payOrOwe(token, r, amt);
                }
            }
        }
        emit CreatorFeesDistributed(token, toWallets, toBurn);
    }

    /// @notice Add TRX to a token's creator pot (used by the migrator for post-graduation DEX fees).
    function addCreatorFees(address token) external payable {
        require(curves[token].creator != address(0), "unknown token");
        creatorPot[token] += msg.value;
    }

    /// @notice Withdraw TRX that could not be pushed (e.g. recipient contract rejected TRX).
    function withdraw() external nonReentrant {
        uint256 amt = owed[msg.sender];
        require(amt > 0, "nothing");
        owed[msg.sender] = 0;
        emit Withdrawn(msg.sender, amt);
        _sendTrx(msg.sender, amt);
    }

    /// @notice Anyone may trigger; funds always go to the immutable treasury.
    function claimProtocolFees() external nonReentrant {
        uint256 amt = protocolFees;
        require(amt > 0, "nothing");
        protocolFees = 0;
        emit ProtocolFeesClaimed(amt);
        _sendTrx(treasury, amt);
    }

    // ---------------------------------------------------------------- views
    function feeConfig(address token)
        external
        view
        returns (address[3] memory recipients, uint16[3] memory bps, uint16 burnBps, uint16 holderBps)
    {
        FeeConfig memory fc = _feeConfig[token];
        return (fc.recipients, fc.bps, fc.burnBps, fc.holderBps);
    }

    function quoteBuy(address token, uint256 trxIn) external view returns (uint256 tokensOut, uint256 fee, uint256 refund) {
        Curve memory c = curves[token];
        require(c.creator != address(0) && !c.complete, "unavailable");
        (tokensOut, fee, refund,) = _quoteBuy(c, trxIn);
    }

    function quoteSell(address token, uint256 tokenAmount) external view returns (uint256 trxOut, uint256 fee) {
        Curve memory c = curves[token];
        require(c.creator != address(0) && !c.complete, "unavailable");
        uint256 gross = (uint256(c.vTrx) * tokenAmount) / (uint256(c.vToken) + tokenAmount);
        fee = (gross * feeBps) / BPS;
        trxOut = gross - fee;
    }

    /// @notice Spot price in sun per whole token (1e18 units), scaled by 1e18.
    function priceOf(address token) external view returns (uint256) {
        Curve memory c = curves[token];
        return (uint256(c.vTrx) * 1e36) / uint256(c.vToken);
    }

    // ---------------------------------------------------------------- owner (no access to funds)
    function setMigrator(address m) external onlyOwner {
        require(migrator == address(0) && m != address(0), "migrator locked");
        migrator = m;
        emit MigratorSet(m);
    }

    function setCreationPaused(bool p) external onlyOwner {
        creationPaused = p;
        emit CreationPaused(p);
    }

    function transferOwnership(address n) external onlyOwner {
        emit OwnershipTransferred(owner, n);
        owner = n; // address(0) renounces
    }

    // ---------------------------------------------------------------- internals
    function _launch(
        string calldata name_,
        string calldata symbol_,
        bytes32 metadataHash,
        FeeConfig memory fc,
        address rewardToken,
        uint256 minHolderBalance
    ) internal returns (address token) {
        uint256 nameLen = bytes(name_).length;
        uint256 symLen = bytes(symbol_).length;
        require(nameLen > 0 && nameLen <= 32 && symLen > 0 && symLen <= 10, "name/symbol");
        if (fc.holderBps > 0) {
            token = rewardTokenFactory.create(name_, symbol_, TOTAL_SUPPLY, rewardToken, minHolderBalance, address(rewardsVault));
            isRewardToken[token] = true;
            rewardTokenOf[token] = rewardToken == address(0) ? address(1) : rewardToken;
        } else {
            token = address(new PandexToken(name_, symbol_, TOTAL_SUPPLY));
        }
        curves[token] = Curve({
            vTrx: uint128(virtualTrx),
            vToken: uint128(virtualToken),
            realTrx: 0,
            sold: 0,
            creator: msg.sender,
            complete: false,
            migrated: false,
            metadataHash: metadataHash
        });
        _feeConfig[token] = fc;
        unchecked { tokenCount++; }
        protocolFees += createFee;
        emit TokenCreated(token, msg.sender, name_, symbol_, metadataHash);
        emit FeeConfigSet(token, fc.recipients, fc.bps, fc.burnBps);
        if (fc.holderBps > 0) emit HolderRewardsSet(token, fc.holderBps, rewardToken, minHolderBalance);
    }

    function _validateFeeConfig(address[] calldata recipients, uint16[] calldata recipientBps, uint16 burnBps, uint16 holderBps)
        internal
        view
        returns (FeeConfig memory fc)
    {
        uint256 n = recipients.length;
        require(n == recipientBps.length && n <= MAX_RECIPIENTS, "fee config");
        fc.holderBps = holderBps;
        if (n == 0) {
            require(uint256(burnBps) + holderBps <= BPS, "fee config");
            uint256 rest = BPS - burnBps - holderBps;
            if (rest > 0) {
                fc.recipients[0] = msg.sender;
                fc.bps[0] = uint16(rest);
            }
            fc.burnBps = burnBps;
            return fc;
        }
        uint256 sum = uint256(burnBps) + holderBps;
        for (uint256 i = 0; i < n; i++) {
            address r = recipients[i];
            require(r != address(0) && r != address(this) && r != BURN_ADDRESS, "recipient");
            require(recipientBps[i] > 0, "recipient bps");
            for (uint256 j = 0; j < i; j++) require(recipients[j] != r, "duplicate");
            fc.recipients[i] = r;
            fc.bps[i] = recipientBps[i];
            sum += recipientBps[i];
        }
        require(sum == BPS, "fee config sum");
        fc.burnBps = burnBps;
    }

    function _buy(address token, uint256 trxIn, uint256 minTokensOut) internal returns (uint256 tokensOut, uint256 refund) {
        Curve storage c = curves[token];
        require(c.creator != address(0), "unknown token");
        require(!c.complete, "curve complete");
        require(trxIn > 0, "zero");

        uint256 fee;
        uint256 netIn;
        (tokensOut, fee, refund, netIn) = _quoteBuy(c, trxIn);
        require(tokensOut > 0 && tokensOut >= minTokensOut, "slippage");

        c.vTrx += uint128(netIn);
        c.vToken -= uint128(tokensOut);
        c.realTrx += uint128(netIn);
        c.sold += uint128(tokensOut);
        _accrueFee(token, fee);

        require(PandexToken(token).transfer(msg.sender, tokensOut), "send tokens");
        emit Trade(token, msg.sender, true, trxIn - refund, tokensOut, fee, c.vTrx, c.vToken);

        if (c.sold == CURVE_SUPPLY) {
            c.complete = true;
            emit CurveComplete(token);
        }
    }

    /// @dev Buys on the curve with no trade fee and sends the tokens to the burn address.
    function _buybackBurn(address token, uint256 trxIn) internal {
        Curve storage c = curves[token];
        uint256 vT = c.vTrx;
        uint256 vK = c.vToken;
        uint256 out = (vK * trxIn) / (vT + trxIn);
        uint256 remaining = CURVE_SUPPLY - c.sold;
        uint256 spent = trxIn;
        if (out > remaining) {
            out = remaining;
            spent = _ceilDiv(vT * remaining, vK - remaining);
        }
        if (out == 0) {
            burnReserve[token] += trxIn;
            return;
        }
        c.vTrx += uint128(spent);
        c.vToken -= uint128(out);
        c.realTrx += uint128(spent);
        c.sold += uint128(out);
        if (trxIn > spent) burnReserve[token] += trxIn - spent;
        require(PandexToken(token).transfer(BURN_ADDRESS, out), "burn");
        emit BuybackBurn(token, spent, out);
        emit Trade(token, address(this), true, spent, out, 0, c.vTrx, c.vToken);
        if (c.sold == CURVE_SUPPLY) {
            c.complete = true;
            emit CurveComplete(token);
        }
    }

    function _quoteBuy(Curve memory c, uint256 trxIn)
        internal
        view
        returns (uint256 tokensOut, uint256 fee, uint256 refund, uint256 netIn)
    {
        fee = (trxIn * feeBps) / BPS;
        netIn = trxIn - fee;
        uint256 vT = c.vTrx;
        uint256 vK = c.vToken;
        tokensOut = (vK * netIn) / (vT + netIn);
        uint256 remaining = CURVE_SUPPLY - c.sold;
        if (tokensOut > remaining) {
            // Partial fill: buy exactly the remaining tokens, refund the rest.
            tokensOut = remaining;
            netIn = _ceilDiv(vT * remaining, vK - remaining);
            fee = _ceilDiv(netIn * feeBps, BPS - feeBps);
            if (netIn + fee > trxIn) fee = trxIn - netIn; // rounding guard (netIn <= trxIn always holds here)
            refund = trxIn - netIn - fee;
        }
    }

    function _accrueFee(address token, uint256 fee) internal {
        if (fee == 0) return;
        uint256 toCreator = (fee * creatorBps) / feeBps;
        creatorPot[token] += toCreator;
        protocolFees += fee - toCreator;
    }

    /// @dev Push TRX; if the recipient rejects it, record it so they can withdraw() later.
    function _payOrOwe(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok,) = payable(to).call{value: amount, gas: 50_000}("");
        if (!ok) owed[to] += amount;
        emit CreatorFeePaid(token, to, amount);
    }

    function _sendTrx(address to, uint256 amount) internal {
        (bool ok,) = payable(to).call{value: amount}("");
        require(ok, "trx send");
    }

    function _ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    receive() external payable {
        revert("use buy");
    }
}
