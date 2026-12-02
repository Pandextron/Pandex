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
    function depositQuote(address token, uint256 amount) external;
}

interface IMigratorBuyback {
    function buyback(address token) external payable returns (uint256 spent, uint256 burned);
    function buybackToken(address token, uint256 amount) external returns (uint256 spent, uint256 burned);
    function migrateToken(address token, address creator, uint256 tokenAmount, address quote, uint256 quoteAmount) external returns (address pool);
}

interface IERC20Q {
    function balanceOf(address) external view returns (uint256);
}

interface IRewardToken {
    function exclude(address account) external;
    function distributeTRX() external payable;
    function notifyRewards(uint256 amount) external;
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
///      - Guardian (beta brake, expires automatically): pause trading/launches/graduation/burns. No fund access.
///      - Fees are pull/distribute based, TRX transfers happen after state updates, all mutating
///        entry points are nonReentrant.
///      Creator fee routing: up to 3 recipient wallets plus an optional buyback-and-burn share and an optional
///      holder-rewards share (paid in TRX or an allowlisted reward token, claimed or auto-paid to holders above a
///      minimum balance). Trades only add to one per-token pot (cheap); anyone can trigger distribution.
///      Each token has a FEE ADMIN (the creator at launch) who can:
///        - change the routing, effective after a 24h public delay; the community share (burn + holder
///          rewards) can only go UP, though it may move between burn and holder rewards
///        - hand the role to another wallet (two-step), or renounce it (routing frozen forever)
///        - hold burns and fire them when it wants (max 7 days, then anyone can fire them)
///      If the fee admin does nothing on-chain for 30 days, the wallet share is redirected to holders and burn
///      until it becomes active again. Pandex (the owner) has NO power over any token's fees or routing.
///      Pairing: a curve is priced in TRX, or in an allowlisted TRC-20 "quote" token (e.g. SUN, JST, HTX). For a
///      paired curve every amount (trades, fees, burns, holder rewards, graduation liquidity) is in that token; the
///      field names below still say "trx" for the quote asset. The quote of a curve never changes after launch.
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
    mapping(address => uint256) public burnReserve; // per token, burn share waiting to be fired (the burn vault)
    mapping(address => uint256) public owed;        // TRX that could not be pushed to a recipient
    mapping(address => address) public rewardTokenOf; // reward-type tokens: token => reward token (TRX = address(1) marker)
    mapping(address => bool) public isRewardToken;
    uint256 public protocolFees;
    uint256 public tokenCount;

    // pairing
    mapping(address => address) public quoteOf;          // token => quote token (address(0) = TRX)
    mapping(address => uint256) public quoteVirtual;     // allowlisted quote => initial virtual reserve (0 = not allowed)
    mapping(address => uint256) public protocolFeesToken; // quote token => protocol fees waiting for the treasury

    // fee admin
    struct PendingConfig {
        FeeConfig fc;
        uint64 effectiveAt; // 0 = nothing pending
    }
    mapping(address => address) public feeAdmin;        // address(0) = renounced
    mapping(address => address) public pendingFeeAdmin; // two-step handover
    mapping(address => uint64) public lastActive;       // last fee-admin action
    mapping(address => PendingConfig) internal _pending;
    mapping(address => bool) public manualBurn;         // true: burns wait for the admin (max BURN_MAX_HOLD)
    mapping(address => uint64) public burnSince;        // when the burn vault last went from empty to non-empty

    address public owner;
    address public migrator; // settable once
    address public router;   // PandexRouter, settable once: may sell to the curve for the wallet that called it
    bool public creationPaused;

    /// @notice Beta safety brake. The guardian (a multisig) can pause trading, launches, graduation and burns
    ///         during an incident. It can never move funds. All guardian power ends for good at guardianExpiry
    ///         (any pause is lifted automatically then) or earlier via renounceGuardian().
    address public guardian;
    uint256 public immutable guardianExpiry;
    bool public tradingPaused;
    uint256 private _lock = 1;

    // ---------------------------------------------------------------- events
    event TokenCreated(address indexed token, address indexed creator, string name, string symbol, bytes32 metadataHash);
    event TokenPaired(address indexed token, address indexed quote, uint256 virtualQuote);
    event QuoteSet(address indexed quote, uint256 virtualQuote);
    event FeeConfigSet(address indexed token, address[3] recipients, uint16[3] bps, uint16 burnBps, uint16 holderBps);
    event FeeConfigProposed(address indexed token, address[3] recipients, uint16[3] bps, uint16 burnBps, uint16 holderBps, uint64 effectiveAt);
    event FeeConfigCancelled(address indexed token);
    event FeeAdminTransferStarted(address indexed token, address indexed from, address indexed to);
    event FeeAdminChanged(address indexed token, address indexed from, address indexed to); // to == 0: renounced
    event BurnModeSet(address indexed token, bool manual);
    event InactiveRedirect(address indexed token, uint256 amount);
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
    event RouterSet(address router);
    event CreatorFeesDistributed(address indexed token, uint256 toRecipients, uint256 toBurn);
    event CreatorFeePaid(address indexed token, address indexed recipient, uint256 amount);
    event BuybackBurn(address indexed token, uint256 trxSpent, uint256 tokensBurned);
    event Withdrawn(address indexed recipient, uint256 amount);
    event ProtocolFeesClaimed(uint256 amount);
    event ProtocolFeesClaimedToken(address indexed quote, uint256 amount);
    event MigratorSet(address migrator);
    event CreationPaused(bool paused);
    event GuardianSet(address guardian);
    event TradingPaused(bool paused);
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

    /// @dev Fee-admin action: also refreshes the activity timestamp.
    modifier onlyFeeAdmin(address token) {
        require(msg.sender == feeAdmin[token] && msg.sender != address(0), "fee admin");
        lastActive[token] = uint64(block.timestamp);
        _;
    }

    modifier whenNotPaused() {
        require(!isTradingPaused(), "trading paused");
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
        guardian = msg.sender;
        guardianExpiry = block.timestamp + guardianPeriod();
        emit OwnershipTransferred(address(0), msg.sender);
        emit GuardianSet(msg.sender);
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
    ) external payable nonReentrant whenNotPaused beforeDeadline(deadline) returns (address token, uint256 bought) {
        return _createToken(name_, symbol_, metadataHash, recipients, recipientBps, burnBps, holderBps, rewardToken, minHolderBalance, minTokensOut, false, address(0), 0);
    }

    /// @notice Same as createToken, but the fee split is locked forever in the same transaction
    ///         (the fee manager role is renounced at launch).
    function createTokenLocked(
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
    ) external payable nonReentrant whenNotPaused beforeDeadline(deadline) returns (address token, uint256 bought) {
        return _createToken(name_, symbol_, metadataHash, recipients, recipientBps, burnBps, holderBps, rewardToken, minHolderBalance, minTokensOut, true, address(0), 0);
    }

    /// @notice Launch a token paired with an allowlisted quote token (e.g. JST): the curve, fees, burns and
    ///         holder rewards are all in that token. The launch fee is still paid in TRX (msg.value).
    ///         `quoteIn` (approve first) makes an optional first buy in the same transaction.
    ///         Holder rewards: in the pair coin itself (no swap), in TRX, or in any allowlisted coin (the vault swaps).
    function createTokenPaired(
        string calldata name_,
        string calldata symbol_,
        bytes32 metadataHash,
        address[] calldata recipients,
        uint16[] calldata recipientBps,
        uint16 burnBps,
        uint16 holderBps,
        address rewardToken,
        uint256 minHolderBalance,
        address quote,
        uint256 quoteIn,
        uint256 minTokensOut,
        uint256 deadline,
        bool lockFees
    ) external payable nonReentrant whenNotPaused beforeDeadline(deadline) returns (address token, uint256 bought) {
        require(quote != address(0) && quoteVirtual[quote] != 0, "quote not allowed");
        require(msg.value == createFee, "create fee");
        // rewardToken: the pair coin itself (paid directly), TRX (address(0)) or any allowlisted coin (vault converts)
        return _createToken(name_, symbol_, metadataHash, recipients, recipientBps, burnBps, holderBps, rewardToken, minHolderBalance, minTokensOut, lockFees, quote, quoteIn);
    }

    function _createToken(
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
        bool lockFees,
        address quote,
        uint256 quoteIn
    ) internal returns (address token, uint256 bought) {
        require(!creationPaused, "paused");
        require(msg.value >= createFee, "create fee");
        FeeConfig memory fc = _validateFeeConfig(recipients, recipientBps, burnBps, holderBps);
        if (holderBps > 0) {
            // any allowlisted reward coin (the vault converts); a paired token may also pay its own pair coin directly
            require(address(rewardTokenFactory) != address(0) && ((quote != address(0) && rewardToken == quote) || rewardsVault.isAllowed(rewardToken)), "reward token");
            require(minHolderBalance <= TOTAL_SUPPLY / 100, "min balance"); // at most 1% of supply
        }
        token = _launch(name_, symbol_, metadataHash, fc, rewardToken, minHolderBalance, quote);
        if (lockFees) {
            feeAdmin[token] = address(0);
            emit FeeAdminChanged(token, msg.sender, address(0));
        }

        uint256 rest = quote == address(0) ? msg.value - createFee : _pullQuote(quote, msg.sender, quoteIn);
        if (rest > 0) {
            uint256 refund;
            (bought, refund) = _buy(token, rest, minTokensOut);
            if (refund > 0) _payQuote(quote, msg.sender, refund);
        }
    }

    // ---------------------------------------------------------------- trading
    /// @notice Buy with all attached TRX. If the curve fills, the unused TRX is refunded.
    function buy(address token, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        whenNotPaused
        beforeDeadline(deadline)
        returns (uint256 tokensOut)
    {
        require(quoteOf[token] == address(0), "paired: use buyWithQuote");
        uint256 refund;
        (tokensOut, refund) = _buy(token, msg.value, minTokensOut);
        if (refund > 0) _sendTrx(msg.sender, refund);
    }

    /// @notice Buy a paired token with its quote token (approve the launchpad first). Unused quote is refunded.
    function buyWithQuote(address token, uint256 quoteIn, uint256 minTokensOut, uint256 deadline)
        external
        nonReentrant
        whenNotPaused
        beforeDeadline(deadline)
        returns (uint256 tokensOut)
    {
        return _buyQuoteFor(token, msg.sender, quoteIn, minTokensOut);
    }

    /// @notice Buy a paired token for another wallet with quote tokens pulled from the caller (the TRX zap).
    function buyForWithQuote(address token, address recipient, uint256 quoteIn, uint256 minTokensOut, uint256 deadline)
        external
        nonReentrant
        whenNotPaused
        beforeDeadline(deadline)
        returns (uint256 tokensOut)
    {
        require(recipient != address(0), "recipient");
        return _buyQuoteFor(token, recipient, quoteIn, minTokensOut);
    }

    function _buyQuoteFor(address token, address recipient, uint256 quoteIn, uint256 minTokensOut) internal returns (uint256 tokensOut) {
        address q = quoteOf[token];
        require(q != address(0), "not paired");
        uint256 got = _pullQuote(q, msg.sender, quoteIn);
        uint256 refund;
        (tokensOut, refund) = _buyTo(token, recipient, got, minTokensOut);
        if (refund > 0) _payQuote(q, recipient, refund);
    }

    /// @notice Buy for another wallet (used by the pay-with-token zap). Tokens and any refund go to `recipient`.
    function buyFor(address token, address recipient, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        whenNotPaused
        beforeDeadline(deadline)
        returns (uint256 tokensOut)
    {
        require(recipient != address(0), "recipient");
        require(quoteOf[token] == address(0), "paired: use buyForWithQuote");
        uint256 refund;
        (tokensOut, refund) = _buyTo(token, recipient, msg.value, minTokensOut);
        if (refund > 0) _sendTrx(recipient, refund);
    }

    /// @notice Sell tokens back to the curve. No approve needed: the launchpad pulls from msg.sender only.
    function sell(address token, uint256 tokenAmount, uint256 minTrxOut, uint256 deadline)
        external
        nonReentrant
        whenNotPaused
        beforeDeadline(deadline)
        returns (uint256 trxOut)
    {
        return _sell(token, msg.sender, tokenAmount, minTrxOut, msg.sender);
    }

    /// @notice The router sells for the wallet that called it (pay-out in TRX/USDT/any coin happens in the router).
    ///         Only the set-once router may call this; proceeds go to the router, which forwards them to `seller`.
    function sellFor(address token, address seller, uint256 tokenAmount, uint256 minOut, uint256 deadline)
        external
        nonReentrant
        whenNotPaused
        beforeDeadline(deadline)
        returns (uint256 out)
    {
        require(msg.sender == router && router != address(0), "router");
        return _sell(token, seller, tokenAmount, minOut, msg.sender);
    }

    function _sell(address token, address seller, uint256 tokenAmount, uint256 minTrxOut, address payTo) internal returns (uint256 trxOut) {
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

        require(PandexToken(token).transferFrom(seller, address(this), tokenAmount), "pull");
        emit Trade(token, seller, false, trxOut, tokenAmount, fee, c.vTrx, c.vToken);
        _payQuote(quoteOf[token], payTo, trxOut);
    }

    // ---------------------------------------------------------------- graduation
    /// @notice Anyone can graduate a completed curve. Sends raised TRX (minus migration fee) and the reserved
    ///         tokens to the migrator. The burn vault stays and is spent buying back on the DEX afterwards.
    function graduate(address token) external nonReentrant whenNotPaused returns (address pool) {
        Curve storage c = curves[token];
        require(c.complete && !c.migrated, "not ready");
        address m = migrator;
        require(m != address(0), "no migrator");
        c.migrated = true;

        address q = quoteOf[token];
        uint256 trxAmount = c.realTrx;
        uint256 mFee = q == address(0) && migrationFee < trxAmount ? migrationFee : 0;
        trxAmount -= mFee;
        protocolFees += mFee;
        c.realTrx = 0;

        bool rewards = isRewardToken[token];
        PandexToken(token).openTransfers();
        if (rewards) IRewardToken(token).exclude(m);
        require(PandexToken(token).transfer(m, POOL_SUPPLY), "token to migrator");
        if (q == address(0)) {
            pool = IPandexMigrator(m).migrate{value: trxAmount}(token, c.creator, POOL_SUPPLY);
        } else {
            _payQuote(q, m, trxAmount);
            pool = IMigratorBuyback(m).migrateToken(token, c.creator, POOL_SUPPLY, q, trxAmount);
        }
        if (rewards) IRewardToken(token).exclude(pool);
        emit Migrated(token, pool, trxAmount, POOL_SUPPLY);
    }

    // ---------------------------------------------------------------- creator fees
    /// @notice Anyone can distribute a token's creator fees according to its fee config.
    ///         Holder share -> rewards; burn share -> burn vault (fired now unless the admin holds burns);
    ///         wallet share -> recipients, or to holders + burn while the fee admin is inactive.
    function distributeCreatorFees(address token) external nonReentrant whenNotPaused {
        Curve storage c = curves[token];
        require(c.creator != address(0), "unknown token");
        _applyDueConfig(token);
        uint256 pot = creatorPot[token];
        require(pot > 0, "nothing");
        creatorPot[token] = 0;
        FeeConfig memory fc = _feeConfig[token];

        uint256 toHolders = (pot * fc.holderBps) / BPS;
        uint256 toBurn = (pot * fc.burnBps) / BPS;
        uint256 toWallets = pot - toHolders - toBurn;
        bool inactive = isInactive(token);
        if (toWallets > 0 && (inactive || fc.recipients[0] == address(0))) {
            // Abandoned (or no wallets): split the wallet share between holders and burn by their weights.
            uint256 hb = fc.holderBps;
            uint256 extra = hb == 0 ? 0 : (toWallets * hb) / (hb + fc.burnBps);
            toHolders += extra;
            toBurn += toWallets - extra;
            if (inactive) emit InactiveRedirect(token, toWallets);
            toWallets = 0;
        }

        address q = quoteOf[token];
        if (toHolders > 0) {
            if (q != address(0) && rewardTokenOf[token] == q) {
                // paired, rewards in the pair coin: paid to holders directly (no swap)
                _payQuote(q, token, toHolders);
                IRewardToken(token).notifyRewards(toHolders);
            } else if (q != address(0)) {
                // paired, rewards in another coin: the vault swaps the pair coin into it
                _payQuote(q, address(rewardsVault), toHolders);
                rewardsVault.depositQuote(token, toHolders);
            } else if (rewardTokenOf[token] == address(1)) {
                IRewardToken(token).distributeTRX{value: toHolders}();
            } else {
                rewardsVault.deposit{value: toHolders}(token);
            }
            emit HolderRewardsFunded(token, toHolders);
        }

        if (toBurn > 0) {
            _addToBurnVault(token, toBurn);
            if (!manualBurn[token] || inactive) _fireBurn(token, burnReserve[token]);
        }

        if (toWallets > 0) {
            uint256 walletBps = BPS - fc.burnBps - fc.holderBps; // sum of recipient bps
            uint256 paid;
            for (uint256 i = 0; i < MAX_RECIPIENTS; i++) {
                address r = fc.recipients[i];
                if (r == address(0)) break;
                bool last = i + 1 == MAX_RECIPIENTS || fc.recipients[i + 1] == address(0);
                uint256 amt = last ? toWallets - paid : (toWallets * fc.bps[i]) / walletBps;
                paid += amt;
                if (q == address(0)) _payOrOwe(token, r, amt);
                else { _payQuote(q, r, amt); emit CreatorFeePaid(token, r, amt); }
            }
        }
        emit CreatorFeesDistributed(token, toWallets, toBurn);
    }

    // ---------------------------------------------------------------- burn vault
    /// @notice Fee admin fires (part of) the burn vault now: buys on the curve, or on the DEX after graduation
    ///         (each DEX buyback moves the price at most ~3%; what is not spent stays in the vault).
    function burnNow(address token, uint256 amount) external nonReentrant whenNotPaused onlyFeeAdmin(token) {
        uint256 v = burnReserve[token];
        if (amount == 0 || amount > v) amount = v;
        require(amount > 0, "vault empty");
        require(_fireBurn(token, amount), "graduating");
    }

    /// @notice Anyone can fire the burn vault when burns are automatic, the fee admin is inactive or renounced,
    ///         or the vault has been held for BURN_MAX_HOLD.
    function burnPending(address token) external nonReentrant whenNotPaused {
        uint256 v = burnReserve[token];
        require(v > 0, "vault empty");
        require(
            !manualBurn[token] || isInactive(token) || feeAdmin[token] == address(0) || block.timestamp >= uint256(burnSince[token]) + burnMaxHold(),
            "held by fee admin"
        );
        require(_fireBurn(token, v), "graduating");
    }

    /// @notice Migrator returns the part of a DEX buyback it could not spend (price limit).
    function refundBurn(address token) external payable {
        require(msg.sender == migrator, "migrator");
        burnReserve[token] += msg.value;
    }

    /// @notice Migrator returns unspent quote tokens of a paired buyback (already transferred here).
    function refundBurnToken(address token, uint256 amount) external {
        require(msg.sender == migrator, "migrator");
        burnReserve[token] += amount;
    }

    function _addToBurnVault(address token, uint256 amount) internal {
        if (burnReserve[token] == 0) burnSince[token] = uint64(block.timestamp);
        burnReserve[token] += amount;
    }

    /// @dev Returns false when nothing can be bought right now (curve complete, waiting for graduation).
    function _fireBurn(address token, uint256 amount) internal returns (bool) {
        Curve storage c = curves[token];
        if (amount == 0 || (c.complete && !c.migrated)) return false;
        burnReserve[token] -= amount;
        if (!c.complete) {
            _buybackBurn(token, amount); // unspent part goes back to the vault
        } else {
            address q = quoteOf[token];
            uint256 spent;
            uint256 burned;
            if (q == address(0)) {
                (spent, burned) = IMigratorBuyback(migrator).buyback{value: amount}(token);
            } else {
                _payQuote(q, migrator, amount);
                (spent, burned) = IMigratorBuyback(migrator).buybackToken(token, amount);
            }
            emit BuybackBurn(token, spent, burned);
        }
        burnSince[token] = burnReserve[token] == 0 ? 0 : uint64(block.timestamp);
        return true;
    }

    // ---------------------------------------------------------------- fee admin
    /// @notice Propose a new fee routing. Takes effect after the config delay (shown publicly meanwhile).
    ///         The community share (burn + holder rewards) can only stay the same or go up.
    function proposeFeeConfig(
        address token,
        address[] calldata recipients,
        uint16[] calldata recipientBps,
        uint16 burnBps,
        uint16 holderBps
    ) external onlyFeeAdmin(token) {
        FeeConfig memory cur = _feeConfig[token];
        // Buyers are protected: the community share (burn + holder rewards) can never shrink.
        // The fee manager may move it between burn and holder rewards, or change the wallets.
        require(uint256(burnBps) + holderBps >= uint256(cur.burnBps) + cur.holderBps, "community share can only go up");
        require(holderBps == 0 || isRewardToken[token], "no rewards on this token");
        FeeConfig memory fc = _validateFeeConfig(recipients, recipientBps, burnBps, holderBps);
        uint64 at = uint64(block.timestamp + configDelay());
        _pending[token] = PendingConfig({fc: fc, effectiveAt: at});
        emit FeeConfigProposed(token, fc.recipients, fc.bps, fc.burnBps, fc.holderBps, at);
    }

    function cancelFeeConfig(address token) external onlyFeeAdmin(token) {
        require(_pending[token].effectiveAt != 0, "nothing pending");
        delete _pending[token];
        emit FeeConfigCancelled(token);
    }

    /// @notice Anyone can apply a proposed routing once its delay has passed (distribution also applies it).
    function applyFeeConfig(address token) external {
        require(_applyDueConfig(token), "not due");
    }

    function _applyDueConfig(address token) internal returns (bool) {
        PendingConfig storage p = _pending[token];
        if (p.effectiveAt == 0 || block.timestamp < p.effectiveAt) return false;
        FeeConfig memory fc = p.fc;
        _feeConfig[token] = fc;
        delete _pending[token];
        emit FeeConfigSet(token, fc.recipients, fc.bps, fc.burnBps, fc.holderBps);
        return true;
    }

    /// @notice Start handing the fee admin role to another wallet (e.g. a community team). It must accept.
    function transferFeeAdmin(address token, address to) external onlyFeeAdmin(token) {
        require(to != address(0), "use renounce");
        pendingFeeAdmin[token] = to;
        emit FeeAdminTransferStarted(token, msg.sender, to);
    }

    function acceptFeeAdmin(address token) external {
        require(msg.sender == pendingFeeAdmin[token] && msg.sender != address(0), "not pending");
        emit FeeAdminChanged(token, feeAdmin[token], msg.sender);
        feeAdmin[token] = msg.sender;
        delete pendingFeeAdmin[token];
        lastActive[token] = uint64(block.timestamp);
    }

    /// @notice Give up the role for good: the routing is frozen and held burns become automatic.
    function renounceFeeAdmin(address token) external onlyFeeAdmin(token) {
        emit FeeAdminChanged(token, msg.sender, address(0));
        feeAdmin[token] = address(0);
        delete pendingFeeAdmin[token];
        if (_pending[token].effectiveAt != 0) {
            delete _pending[token];
            emit FeeConfigCancelled(token);
        }
        if (manualBurn[token]) {
            manualBurn[token] = false;
            emit BurnModeSet(token, false);
        }
    }

    /// @notice Hold burns (fire them with burnNow) or burn automatically at every distribution.
    function setBurnMode(address token, bool manual) external onlyFeeAdmin(token) {
        manualBurn[token] = manual;
        emit BurnModeSet(token, manual);
    }

    /// @notice Proof of life for the inactivity rule. Any fee-admin action counts too.
    function ping(address token) external onlyFeeAdmin(token) {}

    /// @notice True when the fee admin has done nothing for INACTIVITY_PERIOD (renounced tokens never are).
    function isInactive(address token) public view returns (bool) {
        return _isInactive(token);
    }

    // Time windows (virtual so a test build can shorten them).
    function configDelay() public view virtual returns (uint256) { return 24 hours; }
    function inactivityPeriod() public view virtual returns (uint256) { return 30 days; }
    function burnMaxHold() public view virtual returns (uint256) { return 7 days; }

    function _isInactive(address token) internal view returns (bool) {
        return feeAdmin[token] != address(0) && block.timestamp > uint256(lastActive[token]) + inactivityPeriod();
    }

    /// @notice Add TRX to a token's creator pot (used by the migrator for post-graduation DEX fees).
    function addCreatorFees(address token) external payable {
        require(curves[token].creator != address(0), "unknown token");
        require(quoteOf[token] == address(0), "paired: use addCreatorFeesToken");
        creatorPot[token] += msg.value;
    }

    /// @notice Add quote tokens to a paired token's creator pot (pulled from the caller; approve first).
    function addCreatorFeesToken(address token, uint256 amount) external nonReentrant {
        address q = quoteOf[token];
        require(curves[token].creator != address(0) && q != address(0), "not paired");
        creatorPot[token] += _pullQuote(q, msg.sender, amount);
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
    function claimProtocolFeesToken(address quote) external nonReentrant {
        uint256 amt = protocolFeesToken[quote];
        require(amt > 0, "nothing");
        protocolFeesToken[quote] = 0;
        emit ProtocolFeesClaimedToken(quote, amt);
        _payQuote(quote, treasury, amt);
    }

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

    function pendingFeeConfig(address token)
        external
        view
        returns (address[3] memory recipients, uint16[3] memory bps, uint16 burnBps, uint16 holderBps, uint64 effectiveAt)
    {
        PendingConfig memory p = _pending[token];
        return (p.fc.recipients, p.fc.bps, p.fc.burnBps, p.fc.holderBps, p.effectiveAt);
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

    /// @notice Set the trading router ONCE. It can only sell for the wallet that called it (see sellFor).
    function setRouter(address r) external onlyOwner {
        require(router == address(0) && r != address(0), "router locked");
        router = r;
        emit RouterSet(r);
    }

    // ---------------------------------------------------------------- guardian (beta only)
    function guardianPeriod() public view virtual returns (uint256) { return 90 days; }

    function isTradingPaused() public view returns (bool) {
        return tradingPaused && block.timestamp < guardianExpiry;
    }

    function setTradingPaused(bool p) external {
        require(msg.sender == guardian && guardian != address(0), "guardian");
        require(block.timestamp < guardianExpiry, "guardian expired");
        tradingPaused = p;
        emit TradingPaused(p);
    }

    /// @notice Hand the brake to a multisig (only while it is still active).
    function setGuardian(address g) external onlyOwner {
        require(guardian != address(0) && block.timestamp < guardianExpiry, "guardian gone");
        require(g != address(0), "use renounce");
        guardian = g;
        emit GuardianSet(g);
    }

    /// @notice End all guardian power early (e.g. after an audit). Lifts any pause. Irreversible.
    function renounceGuardian() external {
        require(msg.sender == guardian || msg.sender == owner, "guardian");
        guardian = address(0);
        if (tradingPaused) {
            tradingPaused = false;
            emit TradingPaused(false);
        }
        emit GuardianSet(address(0));
    }

    /// @notice Allow a quote token for NEW paired launches, with its initial virtual reserve (in quote units) sized so
    ///         graduation lands at the same market cap as TRX curves. 0 disallows. Live curves are never affected.
    function setQuote(address quote, uint256 virtualQuote) external onlyOwner {
        require(quote != address(0), "quote");
        quoteVirtual[quote] = virtualQuote;
        emit QuoteSet(quote, virtualQuote);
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
        uint256 minHolderBalance,
        address quote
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
        uint256 v0 = quote == address(0) ? virtualTrx : quoteVirtual[quote];
        curves[token] = Curve({
            vTrx: uint128(v0),
            vToken: uint128(virtualToken),
            realTrx: 0,
            sold: 0,
            creator: msg.sender,
            complete: false,
            migrated: false,
            metadataHash: metadataHash
        });
        _feeConfig[token] = fc;
        feeAdmin[token] = msg.sender;
        lastActive[token] = uint64(block.timestamp);
        unchecked { tokenCount++; }
        protocolFees += createFee;
        emit TokenCreated(token, msg.sender, name_, symbol_, metadataHash);
        if (quote != address(0)) {
            quoteOf[token] = quote;
            emit TokenPaired(token, quote, v0);
        }
        emit FeeAdminChanged(token, address(0), msg.sender);
        emit FeeConfigSet(token, fc.recipients, fc.bps, fc.burnBps, fc.holderBps);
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
        return _buyTo(token, msg.sender, trxIn, minTokensOut);
    }

    function _buyTo(address token, address to, uint256 trxIn, uint256 minTokensOut) internal returns (uint256 tokensOut, uint256 refund) {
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

        require(PandexToken(token).transfer(to, tokensOut), "send tokens");
        emit Trade(token, to, true, trxIn - refund, tokensOut, fee, c.vTrx, c.vToken);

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
        address q = quoteOf[token];
        if (q == address(0)) protocolFees += fee - toCreator;
        else protocolFeesToken[q] += fee - toCreator;
    }

    /// @dev Pull quote tokens, verified by balance change (tolerates TRC-20s that return nothing).
    function _pullQuote(address q, address from, uint256 amount) internal returns (uint256 got) {
        if (amount == 0) return 0;
        uint256 b0 = IERC20Q(q).balanceOf(address(this));
        (bool ok,) = q.call(abi.encodeWithSelector(0x23b872dd, from, address(this), amount));
        require(ok, "quote pull");
        got = IERC20Q(q).balanceOf(address(this)) - b0;
        require(got > 0, "quote pull");
    }

    /// @dev Pay TRX (q == 0) or a quote token, verified by the recipient's balance change.
    function _payQuote(address q, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (q == address(0)) return _sendTrx(to, amount);
        uint256 b0 = IERC20Q(q).balanceOf(to);
        (bool ok,) = q.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
        require(ok && IERC20Q(q).balanceOf(to) >= b0 + amount, "quote send");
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
