"use strict";

// FDCX (FearDC) coin definition. Forked from coins/btc.js. FDCX is a Bitcoin Core fork, so the
// block/tx/merkle machinery is unchanged - only the chain's economics + identity differ:
//   - flat 64 FDCX/block for heights 1..52,116,287, then 0 (no halving); cap 3,335,442,368
//   - 1-minute blocks; difficulty retargets on every block (ASERT, half-life 288 blocks)
//   - COIN = 1e8; unit FDCX, atomic unit "fearcent" (src/policy/feerate.h CURRENCY_UNIT/ATOM)
// The PoW hash is FDCXHash, but the block-IDENTITY hash stays SHA-256d, so the explorer needs no
// hashing changes - fdcxd validates PoW and the explorer just reads it over RPC.
// No exchange/price feed yet (FDCX is unlisted) - the fiat plumbing is kept but inert.

const Decimal = require("decimal.js");
const Decimal8 = Decimal.clone({ precision:8, rounding:8 });

const EMISSION_END = 52116287;   // last block that pays 64 FDCX (52,116,287 * 64 = 3,335,442,368)

// FDCX testnet, regtest and signet genesis coinbase is byte-identical to Bitcoin's (unchanged pszTimestamp + output pubkey),
// so its txid == the merkle root 4a5e1e... there; only the block hash + time differ per net. Mainnet has its own, GENESIS_MAIN.
const GENESIS_COINBASE_TXID = "4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b";
const GENESIS_COINBASE_HEX = "01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff4d04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73ffffffff0100f2052a01000000434104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac00000000";
const GENESIS_COINBASE_SCRIPTSIG = "04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73";
const GENESIS_OUTPUT_HEX = "4104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac";
const GENESIS_OUTPUT_ASM = "04678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5f OP_CHECKSIG";

// mainnet genesis with its coinbase: headline of Day D, one OP_RETURN output with 0 FDCX
const GENESIS_MAIN = {
	hash: "6506e8ca71fe082c25d54137a2fe804abe2212a03d99ab3cb7ef1963fcc18243", time: 1796580000,
	txid: "4b2bf11fd8c9a17e65e670eef435c42a72e3ddee4936a458289b33d1ef79ea89",
	hex: "01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff4f04ffff001d010447323032362d31322d30363a2046444358206d61696e6e6574207374617274732061207765656b206166746572207175616e74756d206e6577732073686f6f6b20426974636f696effffffff010000000000000000016a00000000",
	scriptSig: "04ffff001d010447323032362d31322d30363a2046444358206d61696e6e6574207374617274732061207765656b206166746572207175616e74756d206e6577732073686f6f6b20426974636f696e",
	size: 140, weight: 560, // no witness: vsize = size
	value: 0, outputHex: "6a", outputAsm: "OP_RETURN", outputType: "nulldata",
	text: "2026-12-06: FDCX mainnet starts a week after quantum news shook Bitcoin",
};

// genesis coinbase of the other networks (Bitcoin's, see above)
const GENESIS_OTHER = {
	txid: GENESIS_COINBASE_TXID, hex: GENESIS_COINBASE_HEX, scriptSig: GENESIS_COINBASE_SCRIPTSIG,
	size: 204, weight: 816, value: 50, outputHex: GENESIS_OUTPUT_HEX, outputAsm: GENESIS_OUTPUT_ASM, outputType: "pubkey",
};

function genesisCoinbaseOf(net) {
	return net == "main" ? GENESIS_MAIN : GENESIS_OTHER;
}

// per-network genesis identity (block hash + time), from src/kernel/chainparams.cpp.
const GENESIS = {
	main:    { hash:GENESIS_MAIN.hash, time:GENESIS_MAIN.time },
	test:    { hash:"bcaff5c768de17bbe84be0559143324eff609268519dca3e0bf934b870006583", time:1795336056 },
	regtest: { hash:"31c66469e9ff657e736aeedfeaf172e98625bb70112e399cb72853b2f7dd4b46", time:1296688602 },
	signet:  { hash:"00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6", time:1598918400 },
};

function genesisCoinbaseTx(net) {
	const c = genesisCoinbaseOf(net);
	// address intentionally omitted: a pubkey output renders as an FDCX-prefixed address the explorer derives at
	// view time, an OP_RETURN output has none. Genesis coinbase is unspendable, so this is cosmetic only.
	const script = { asm: c.outputAsm, hex: c.outputHex, type: c.outputType };

	if (c.outputType == "pubkey")
		script.reqSigs = 1;

	return {
		hex: c.hex,
		txid: c.txid,
		hash: c.txid,
		version: 1, size: c.size, vsize: c.size, weight: c.weight, locktime: 0,
		vin: [ { coinbase: c.scriptSig, sequence: 4294967295 } ],
		vout: [ { value: c.value, n: 0, scriptPubKey: script } ],
		blockhash: GENESIS[net].hash, time: GENESIS[net].time, blocktime: GENESIS[net].time,
	};
}

function genesisBlockStats(net) {
	return {
		avgfee:0, avgfeerate:0, avgtxsize:0, blockhash:GENESIS[net].hash,
		feerate_percentiles:[0,0,0,0,0], height:0, ins:0, maxfee:0, maxfeerate:0, maxtxsize:0,
		medianfee:0, mediantime:GENESIS[net].time, mediantxsize:0, minfee:0, minfeerate:0, mintxsize:0,
		outs:1, subsidy:Math.round(genesisCoinbaseOf(net).value * 100000000), swtotal_size:0, swtotal_weight:0, swtxs:0, time:GENESIS[net].time,
		total_out:0, total_size:0, total_weight:0, totalfee:0, txs:1,
		// note: an OP_RETURN output never enters the UTXO set
		utxo_increase:(genesisCoinbaseOf(net).outputType == "nulldata" ? 0 : 1), utxo_size_inc:(genesisCoinbaseOf(net).outputType == "nulldata" ? 0 : 117),
	};
}

const currencyUnits = [
	{
		type:"native",
		name:"FDCX",
		multiplier:1,
		default:true,
		values:["", "fdcx", "FDCX"],
		decimalPlaces:8
	},
	{
		type:"native",
		name:"mFDCX",
		multiplier:1000,
		values:["mfdcx"],
		decimalPlaces:5
	},
	{
		type:"native",
		name:"fearcent",
		multiplier:100000000,
		values:["fearcent", "fearcents"],
		decimalPlaces:0
	},
	{
		type:"exchanged",
		name:"USD",
		multiplier:"usd",
		values:["usd"],
		decimalPlaces:2,
		symbol:"$"
	},
	{
		type:"exchanged",
		name:"EUR",
		multiplier:"eur",
		values:["eur"],
		decimalPlaces:2,
		symbol:"€"
	},
];

module.exports = {
	name:"FearDC",
	ticker:"FDCX",
	logoUrlsByNetwork:{
		"main":"./img/network-mainnet/logo.svg",
		"test":"./img/network-testnet/logo.svg",
		"regtest":"./img/network-regtest/logo.svg",
		"signet":"./img/network-signet/logo.svg"
	},
	coinIconUrlsByNetwork:{
		"main":"./img/network-mainnet/coin-icon.svg",
		"test":"./img/network-testnet/coin-icon.svg",
		"signet":"./img/network-signet/coin-icon.svg",
		"regtest":"./img/network-regtest/coin-icon.svg"
	},
	coinColorsByNetwork: {
		"main": "#0f8b8d",   // FDCX teal (brand), same as the mark in public/img/network-*/ (share/pixmaps/fdcx-logo.svg)
		"test": "#1daf00",
		"signet": "#af008c",
		"regtest": "#777"
	},
	siteTitlesByNetwork: {
		"main":"FDCX Explorer",
		"test":"FDCX Testnet Explorer",
		"regtest":"FDCX Regtest Explorer",
		"signet":"FDCX Signet Explorer",
	},
	demoSiteUrlsByNetwork: {
		"main": "https://explorer.feardc.net",
	},
	knownTransactionsByNetwork: {
		main: GENESIS_MAIN.txid,
		test: GENESIS_COINBASE_TXID,
		regtest: GENESIS_COINBASE_TXID,
		signet: GENESIS_COINBASE_TXID
	},
	miningPoolsConfigUrls:[],   // no external (Bitcoin) pool-identification lists
	maxBlockWeight: 4000000,
	maxBlockSize: 1000000,
	minTxBytes: 166,
	minTxWeight: 166 * 4,
	// difficulty adjusts on every block (ASERT, chainparams nASERTHalfLife = 288 blocks of 60 s, 4.8 hours):
	// the home page shows the change over one half-life
	difficultyHalfLifeBlocks: 288,
	// compact bits of powLimit (chainparams.cpp), the lowest difficulty; it can not adjust below it
	powLimitBitsByNetwork: {
		"main": "1e00ffff",
		"test": "2000ffff",
		"regtest": "207fffff",
		"signet": "1e0377ae"
	},
	maxSupplyByNetwork: {
		"main": new Decimal(3335442368),
		"test": new Decimal(3335442368),
		"regtest": new Decimal(3335442368),
		"signet": new Decimal(3335442368)
	},
	targetBlockTimeSeconds: 60,
	targetBlockTimeMinutes: 1,
	currencyUnits:currencyUnits,
	currencyUnitsByName:{"FDCX":currencyUnits[0], "mFDCX":currencyUnits[1], "fearcent":currencyUnits[2]},
	baseCurrencyUnit:currencyUnits[2],       // fearcent (1e8), the atomic unit
	defaultCurrencyUnit:currencyUnits[0],    // FDCX
	feeSatoshiPerByteBucketMaxima: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25, 50, 75, 100, 150],

	// address encoding per chain (src/kernel/chainparams.cpp), in bitcoinjs network format. Extended keys
	// keep Bitcoin's BIP32 version bytes (xpub/tpub), so only the address bytes and bech32 prefix differ.
	addressNetworksByNetwork: {
		"main":     { messagePrefix:"\x18Bitcoin Signed Message:\n", bech32:"fdcx",  pubKeyHash:35,  scriptHash:40,  wif:163 },
		"test":     { messagePrefix:"\x18Bitcoin Signed Message:\n", bech32:"tfdcx", pubKeyHash:111, scriptHash:196, wif:239 },
		"testnet4": { messagePrefix:"\x18Bitcoin Signed Message:\n", bech32:"tfdcx", pubKeyHash:111, scriptHash:196, wif:239 },
		"signet":   { messagePrefix:"\x18Bitcoin Signed Message:\n", bech32:"tfdcx", pubKeyHash:111, scriptHash:196, wif:239 },
		"regtest":  { messagePrefix:"\x18Bitcoin Signed Message:\n", bech32:"rfdcx", pubKeyHash:111, scriptHash:196, wif:239 },
	},

	// FDCX has no halving: emission is flat 64 to block EMISSION_END, then 0. We model that as a single
	// "halving" at the first zero-subsidy block (EMISSION_END + 1, reward 64 -> 0), the same way Bitcoin's
	// halving height is the first block with the new reward, so the Emission End countdown and its
	// "New Subsidy" show the real emission end.
	halvingBlockIntervalsByNetwork: {
		"main": EMISSION_END + 1,
		"test": EMISSION_END + 1,
		"regtest": EMISSION_END + 1,
		"signet": EMISSION_END + 1
	},

	terminalHalvingCountByNetwork: {
		"main": 1,
		"test": 1,
		"regtest": 1,
		"signet": 1
	},

	// exact supply at a height (used by utils.estimatedSupply until the UTXO set summary is loaded):
	// blocks 1..EMISSION_END pay 64 each; the genesis coinbase is unspendable and not counted, the same
	// as gettxoutsetinfo's total_amount
	supplyAtHeightFunction:function(height, chain) {
		return new Decimal(64).times(Math.max(0, Math.min(height, EMISSION_END)));
	},

	utxoSetCheckpointsByNetwork: {},

	genesisBlockHashesByNetwork:{
		"main":    GENESIS.main.hash,
		"test":    GENESIS.test.hash,
		"regtest": GENESIS.regtest.hash,
		"signet":  GENESIS.signet.hash,
	},
	genesisCoinbaseTransactionIdsByNetwork: {
		"main":    GENESIS_MAIN.txid,
		"test":    GENESIS_COINBASE_TXID,
		"regtest": GENESIS_COINBASE_TXID,
		"signet":  GENESIS_COINBASE_TXID
	},
	genesisCoinbaseTransactionsByNetwork:{
		"main":    genesisCoinbaseTx("main"),
		"test":    genesisCoinbaseTx("test"),
		"regtest": genesisCoinbaseTx("regtest"),
		"signet":  genesisCoinbaseTx("signet")
	},
	genesisBlockStatsByNetwork:{
		"main":    genesisBlockStats("main"),
		"test":    genesisBlockStats("test"),
		"regtest": genesisBlockStats("regtest"),
		"signet":  genesisBlockStats("signet")
	},
	testData: { txDisplayTestList: {} },
	genesisCoinbaseOutputAddressScripthash:"740485f380ff6379d11ef6fe7d7cdd68aea7f8bd0d953d9fdf3531fb7d531833",
	historicalData: [],

	// No FDCX price feed yet (unlisted). Kept as inert plumbing so re-enabling is a one-spot change:
	// point jsonUrl + selector at a real source, and set BTCEXP_QUERY_EXCHANGE_RATES=true. Globally
	// gated off by that env var (default false in .env), so this never fires today.
	exchangeRateData:{
		jsonUrl:null,
		responseBodySelectorFunction:function(responseBody) { return null; }
	},
	goldExchangeRateData:{
		jsonUrl:null,
		responseBodySelectorFunction:function(responseBody) { return null; }
	},
	blockRewardFunction:function(blockHeight, chain) {
		// flat 64 FDCX for heights 1..EMISSION_END, then 0 (fees only). No halving.
		return (blockHeight >= 1 && blockHeight <= EMISSION_END) ? new Decimal8(64) : new Decimal8(0);
	}
};
