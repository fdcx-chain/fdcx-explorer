"use strict";

// Wallet calls for the FearDC light wallet, under /api/wallet/. They answer only the FearDC user agent
// ("FearDC/<version>"), and the tip check also Verlihub ("... Verlihub/<version> ..."), anything else gets 403:
// a filter that keeps browsers, bots and other wallets off, not a lock (a user agent can be copied). The real
// limits are the API rate limit, the bounded input below, and the node checking every transaction sent.
//
// Mounted in app.js before the session and CSRF middleware: these requests carry no browser session, so
// they create none and need no CSRF token. app.js skips its body parsers here, the router parses its own
// body, so a broken or oversized one gets a JSON error too. Every answer is JSON, except the tip check: a hub
// reads its one plain line without a JSON parser.

const express = require('express');
const bodyParser = require('body-parser');
const router = express.Router();
const crypto = require("crypto");
const bitcoinjs = require('bitcoinjs-lib');
const ecc = require('tiny-secp256k1');

const Decimal = require("decimal.js");

const utils = require('./../app/utils.js');
const config = require("./../app/config.js");
const coreApi = require("./../app/api/coreApi.js");
const electrumAddressApi = require("./../app/api/electrumAddressApi.js");
const walletSends = require("./../app/walletSends.js");
const costLimit = require("./../app/costLimit.js");

// taproot (bech32m) addresses need the curve library to turn into scripts
bitcoinjs.initEccLib(ecc);

const maxAddresses = 50;         // addresses per request (each costs three Electrum calls)
const maxTxHexLength = 100000;   // hex characters of a signed transaction (50 KB, a wallet payment is far smaller)
const maxHistoryShown = 25;      // newest transactions in a history answer
const maxInputLookups = 400;     // transactions read for inputs of own payments shown, a payment of FearDC takes at most 200 coins
const coinbaseMaturity = 100;    // COINBASE_MATURITY of the node: a mined coin can be spent in a block this many blocks after its own
const maxUtxos = 1000;           // coins in a utxos answer, largest first; a payment of FearDC takes at most 200
const maxMemoBytes = 80;         // bytes of OP_RETURN data in a history answer
const maxPendingRead = 50;       // unconfirmed transactions of an address read to tell own payments from incoming ones

const userAgentRegex = /^FearDC\/[0-9]/;
const hubAgentRegex = /\(compatible; Verlihub\/[0-9]/; // note: hub sends "Mozilla/5.0 (compatible; Verlihub/<version>; ...)"
const tipPathRegex = /^\/tip\//i;

// cost of one request in the visitor's budget (app/costLimit.js), about the Electrum calls it makes
function requestCost(req) {
	if (req.method == "POST") {
		return 1;
	}

	const parts = req.path.split("/"); // "", call, argument
	const call = String(parts[1] || "").toLowerCase(); // note: express routes are case insensitive

	if (call == "addresses") {
		// note: counted on the decoded list, like the route reads it
		let list = String(parts[2] || "");
		try {
			list = decodeURIComponent(list);

		} catch (err) {
			// a broken escape: express refuses the request before the route
		}

		const count = list.split(",").filter(a => a.length > 0).length;

		return 3 * Math.min(maxAddresses, Math.max(1, count)); // note: young coins can need a block read each, blocks are cached
	}

	if (call == "history") {
		return 2; // note: plus 1 for each transaction it reads from the node, not from the cache (see the route)
	}

	if (call == "utxos") {
		return 4; // note: young coins can need a block read each, blocks are cached
	}

	if (call == "tip") {
		return 2; // note: the transaction and the one its first input spends, both read from the node, never cached
	}

	return 1;
}

function fail(res, status, error) {
	res.status(status).json({success:false, error:error});
}

// takes cost from the visitor's budget during a call: when it is used up, the call stops with {outOfBudget:true}
function charge(req, cost) {
	if (cost > 0 && !costLimit.spend(req, cost)) {
		throw {outOfBudget:true};
	}
}

// how many of these transactions the node must be asked for, the others come from the cache
function freshReads(txids) {
	return [...new Set(txids)].filter(txid => !coreApi.isRawTransactionCached(txid)).length;
}

// a call stopped by the cost limit: 429 with the time until the budget is full again
function failOutOfBudget(req, res) {
	res.set("Retry-After", String(costLimit.retryAfter(req)));
	fail(res, 429, "Too many requests, please try again later.");
}

// {address, scripthash} of an address of the active chain, or null when it is not a valid address. Address is the
// form the node uses (bech32 in lower case, it may come in upper case), so it can be compared with node answers.
function addressInfo(text) {
	// note: witness versions above 1 are not in use, bitcoinjs writes a long warning to the log for each one it converts
	try {
		if (bitcoinjs.address.fromBech32(text).version > 1) {
			return null;
		}

	} catch (err) {
		// a base58 address or no address, checked below
	}

	try {
		const network = utils.addressNetwork();
		const script = bitcoinjs.address.toOutputScript(text, network);

		return {
			address: bitcoinjs.address.fromOutputScript(script, network),
			scripthash: crypto.createHash("sha256").update(script).digest().reverse().toString("hex")
		};

	} catch (err) {
		return null;
	}
}

// an Electrum or node error as a short text for the client, never a stack or server path
function errorText(err) {
	if (err && typeof err.message === "string") {
		return err.message.substring(0, 200);
	}

	if (err && typeof err.error === "string") {
		return err.error.substring(0, 200);
	}

	return "Request failed.";
}

// the server's answer to a send that the node refused is a JSON-RPC error {code, message}; a lost connection, no
// server, busy or a time limit are other objects, there the node may still have the transaction
function nodeRefused(err) {
	return !!err && !(err instanceof Error) && (typeof err.code === "number") && (typeof err.message === "string");
}


router.use((req, res, next) => {
	const agent = req.get("user-agent") || "";

	// note: hubs check tips of their users, only that call is theirs
	if (!userAgentRegex.test(agent) && !(tipPathRegex.test(req.path) && hubAgentRegex.test(agent))) {
		fail(res, 403, "Forbidden");

		return;
	}

	if (!config.addressApi) {
		fail(res, 503, "No address index on this explorer.");

		return;
	}

	next();
});

router.use((req, res, next) => {
	if (!costLimit.spend(req, requestCost(req))) {
		res.set("Retry-After", String(costLimit.retryAfter(req)));
		fail(res, 429, "Too many requests, please try again later.");

		return;
	}

	next();
});

// after the user-agent check, so others are refused before their body is read; 100 KB holds maxTxHexLength
router.use(bodyParser.json({limit: "100kb"}));

// A mined coin younger than coinbaseMaturity blocks is immature, the node refuses a payment that spends it
// before. Only coins of the last coinbaseMaturity blocks are checked: the mined one of a block is its first
// transaction, so one block read per height tells it, at most coinbaseMaturity reads, cached.
// Gives height -> txid of the mined transaction of that block.
async function youngMined(unspent, tip) {
	// note: spending block is the next one, tip + 1, it must be coinbaseMaturity blocks after the coin
	const young = [...new Set(unspent.filter(u => u.height > 0 && tip + 1 - u.height < coinbaseMaturity).map(u => u.height))];
	const blocks = await Promise.all(young.map(height => coreApi.getBlockByHeight(height)));
	const minedAt = new Map();

	young.forEach((height, index) => {
		const block = blocks[index];

		if (block && Array.isArray(block.tx) && block.tx.length > 0) {
			minedAt.set(height, (typeof block.tx[0] === "string") ? block.tx[0] : block.tx[0].txid);
		}
	});

	return minedAt;
}

// unspent outputs of one address (to build a payment), immature ones with "wait" blocks left; confirmed ones first,
// then the largest, at most maxUtxos of them (anyone can send many tiny coins to an address), "count" is all of them
router.get("/utxos/:address", async (req, res) => {
	const info = addressInfo(String(req.params.address));
	if (!info) {
		fail(res, 400, "Invalid address");

		return;
	}

	const {address, scripthash} = info;

	try {
		const [all, chainInfo] = await Promise.all([
			electrumAddressApi.getScripthashUnspent(scripthash),
			coreApi.getBlockchainInfo()
		]);

		const unspent = all.slice().sort((a, b) => (Number(b.height > 0) - Number(a.height > 0)) || (b.value - a.value)).slice(0, maxUtxos);
		const tip = chainInfo.blocks;
		const minedAt = await youngMined(unspent, tip);

		res.json({
			success: true,
			address: address,
			tip: tip,
			count: all.length,
			utxos: unspent.map(u => {
				const immature = (minedAt.get(u.height) === u.tx_hash);

				return {txid:u.tx_hash, vout:u.tx_pos, value:u.value, height:u.height, immature:immature, wait:immature ? (u.height + coinbaseMaturity - 1 - tip) : 0};
			})
		});

	} catch (err) {
		utils.logError("walletApi.utxos", err);

		fail(res, 503, errorText(err));
	}
});

// Smallest units that unconfirmed payments of others bring to the address. "unconfirmed" of Electrum is one net
// value of own payments going out and payments of others coming in, a wallet needs them apart. A payment is own
// when its first input is a coin of the address: a wallet signs all inputs of a payment with one key.
// Each unconfirmed transaction read costs 2 (it and the one its first input spends) from the visitor's budget: when
// it is used up, nothing is read and the call fails with {outOfBudget:true}.
async function incomingOf(history, address, req) {
	const pending = history.filter(item => !(item.height > 0)).slice(0, maxPendingRead);
	let incoming = 0;

	charge(req, 2 * pending.length);

	await Promise.all(pending.map(async item => {
		try {
			const tx = await coreApi.getRawTransaction(item.tx_hash);

			if (!tx || (await firstInputAddress(tx, address, new Map())) == address) {
				return;
			}

			tx.vout.forEach(vout => {
				if (vout.scriptPubKey && utils.getVoutAddresses(vout).includes(address)) {
					incoming += toSats(vout.value);
				}
			});

		} catch (err) {
			// transaction left the mempool meanwhile, it brings nothing
		}
	}));

	return incoming;
}

// balance and transaction count of several addresses at once (for polling: a change means "fetch details"),
// "immature" is the part of confirmed that comes from mining and can not be spent yet, "incoming" the part of
// unconfirmed that payments of others bring (the rest is own payments going out), "tip" the height of the chain
router.get("/addresses/:addresses", async (req, res) => {
	const addresses = [...new Set(String(req.params.addresses).split(",").filter(a => a.length > 0))];
	if (addresses.length == 0 || addresses.length > maxAddresses) {
		fail(res, 400, `Give 1 to ${maxAddresses} addresses, separated by commas.`);

		return;
	}

	try {
		const tip = (await coreApi.getBlockchainInfo()).blocks;

		const results = await Promise.all(addresses.map(async (text) => {
			const info = addressInfo(text);
			if (!info) {
				return {address:text, error:"Invalid address"};
			}

			const [balance, history, unspent] = await Promise.all([
				electrumAddressApi.getScripthashBalance(info.scripthash),
				electrumAddressApi.getScripthashHistory(info.scripthash),
				electrumAddressApi.getScripthashUnspent(info.scripthash)
			]);

			const [minedAt, incoming] = await Promise.all([youngMined(unspent, tip), incomingOf(history, info.address, req)]);
			const immature = unspent.filter(u => minedAt.get(u.height) === u.tx_hash).reduce((sum, u) => sum + u.value, 0);

			return {address:info.address, confirmed:balance.confirmed, unconfirmed:balance.unconfirmed, incoming:incoming, immature:immature, txCount:history.length};
		}));

		res.json({success:true, tip:tip, addresses:results});

	} catch (err) {
		if (err && err.outOfBudget) {
			failOutOfBudget(req, res);

			return;
		}

		utils.logError("walletApi.addresses", err);

		fail(res, 503, errorText(err));
	}
});

// unconfirmed transactions (height 0 or -1) are the newest
function historyOrder(item) {
	return (item.height > 0) ? item.height : Number.MAX_SAFE_INTEGER;
}

// smallest units of an output value
function toSats(value) {
	return new Decimal(value).times(1e8).toNumber();
}

// first output that pays someone else, the receiver of a payment
function otherOutputAddress(tx, address) {
	for (const vout of tx.vout) {
		const addresses = vout.scriptPubKey ? utils.getVoutAddresses(vout) : [];

		if (addresses.length > 0 && addresses[0] != address) {
			return addresses[0];
		}
	}

	return "";
}

// data of the first OP_RETURN output in hex, "" when there is none; a wallet puts a note of the payer there,
// FearDC writes "feardc:" and a hash of hub name and nick, so the receiver can tell which user paid
function memoOf(tx) {
	// note: OP_RETURN of a mined transaction is the block's witness commitment, no payer wrote it
	if (tx.vin.length > 0 && tx.vin[0].coinbase) {
		return "";
	}

	for (const vout of tx.vout) {
		const hex = (vout.scriptPubKey && typeof vout.scriptPubKey.hex === "string") ? vout.scriptPubKey.hex : "";

		if (!hex.startsWith("6a")) {
			continue;
		}

		const script = Buffer.from(hex, "hex");
		let pos = 1;
		let size = 0;

		if (script.length < 2) {
			return "";
		}

		const op = script[pos++];

		if (op >= 0x01 && op <= 0x4b) {
			size = op;
		} else if (op == 0x4c && script.length > pos) {
			size = script[pos++];
		} else if (op == 0x4d && script.length > pos + 1) {
			size = script.readUInt16LE(pos);
			pos += 2;
		} else {
			return "";
		}

		if (pos + size > script.length) {
			return "";
		}

		return script.subarray(pos, pos + Math.min(size, maxMemoBytes)).toString("hex");
	}

	return "";
}

// address that paid the first input: the address itself when it spent own coins, "coinbase" for a mined block
async function firstInputAddress(tx, address, ownOutputs) {
	if (!tx || tx.vin.length == 0) {
		return "";
	}

	const vin = tx.vin[0];

	if (vin.coinbase) {
		return "coinbase";
	}

	if (ownOutputs.has(`${vin.txid}:${vin.vout}`)) {
		return address;
	}

	try {
		const prevTx = await coreApi.getRawTransaction(vin.txid);
		const prevOut = prevTx && prevTx.vout[vin.vout];
		const addresses = prevOut ? utils.getVoutAddresses(prevOut) : [];

		return addresses.length > 0 ? addresses[0] : "";

	} catch (err) {
		return "";
	}
}

// Newest transactions of one address with what it received and sent in each (smallest units), for the wallet history.
// "?after=<height>" asks only for transactions of later blocks and unconfirmed ones, a wallet keeps the older ones it
// has. Read are only the transactions shown, and for each the one its first input spends: it tells who paid, and a
// payment of the address itself (a wallet signs all inputs of a payment with one key, so its first input is a coin
// of the address). Only of these own payments all inputs are read, up to maxInputLookups transactions, for what they
// spent. Each transaction read from the node (not from the cache) costs 1 from the visitor's budget.
router.get("/history/:address", async (req, res) => {
	const info = addressInfo(String(req.params.address));
	if (!info) {
		fail(res, 400, "Invalid address");

		return;
	}

	const afterText = (typeof req.query.after === "string") ? req.query.after : "0";
	if (!/^[0-9]{1,9}$/.test(afterText)) {
		fail(res, 400, "Give the block height after which transactions are wanted.");

		return;
	}

	const after = Number(afterText);
	const {address, scripthash} = info;

	try {
		const [history, chainInfo] = await Promise.all([
			electrumAddressApi.getScripthashHistory(scripthash),
			coreApi.getBlockchainInfo()
		]);

		// note: unconfirmed ones always come, a wallet can not tell from its own list whether they still wait
		const read = history.filter(item => !(item.height > 0) || item.height > after).sort((a, b) => historyOrder(b) - historyOrder(a)).slice(0, maxHistoryShown);

		charge(req, freshReads(read.map(item => item.tx_hash)));

		const txs = await coreApi.getRawTransactions(read.map(item => item.tx_hash));

		charge(req, freshReads(txs.filter(tx => tx && tx.vin.length > 0 && !tx.vin[0].coinbase).map(tx => tx.vin[0].txid)));

		const payers = await Promise.all(txs.map(tx => firstInputAddress(tx, address, new Map())));

		// note: inputs of a payment of others are never coins of the address
		const ownInputs = new Set();

		txs.forEach((tx, index) => {
			if (tx && payers[index] == address) {
				tx.vin.forEach(vin => {
					if (ownInputs.size < maxInputLookups) {
						ownInputs.add(vin.txid);
					}
				});
			}
		});

		charge(req, freshReads([...ownInputs]));

		const spentTxs = new Map(); // txid -> transaction whose outputs inputs of own payments spend
		const spentList = await Promise.all([...ownInputs].map(txid => coreApi.getRawTransaction(txid).catch(() => null)));

		spentList.forEach(prevTx => {
			if (prevTx) {
				spentTxs.set(prevTx.txid, prevTx);
			}
		});

		const shown = read.map((item, index) => {
			const tx = txs[index];
			let received = 0;
			let sent = 0;

			if (tx) {
				tx.vout.forEach(vout => {
					if (vout.scriptPubKey && utils.getVoutAddresses(vout).includes(address)) {
						received += toSats(vout.value);
					}
				});

				if (payers[index] == address) {
					tx.vin.forEach(vin => {
						const prevTx = spentTxs.get(vin.txid);
						const prevOut = prevTx ? prevTx.vout[vin.vout] : null;

						if (prevOut && prevOut.scriptPubKey && utils.getVoutAddresses(prevOut).includes(address)) {
							sent += toSats(prevOut.value);
						}
					});
				}
			}

			return {
				txid: item.tx_hash,
				height: (item.height > 0) ? item.height : 0,
				time: tx ? (tx.blocktime || tx.time || 0) : 0,
				received: received,
				sent: sent,
				from: payers[index],
				to: tx ? otherOutputAddress(tx, address) : "",
				memo: tx ? memoOf(tx) : ""
			};
		});

		res.json({success:true, address:address, tip:chainInfo.blocks, txCount:history.length, txs:shown});

	} catch (err) {
		if (err && err.outOfBudget) {
			failOutOfBudget(req, res);

			return;
		}

		utils.logError("walletApi.history", err);

		fail(res, 503, errorText(err));
	}
});

// Tip check of a hub: what one transaction paid to one address, as one plain line
// "<confirmations> <smallest units paid to the address> <block time> <memo hex or ->", block time 0 while unconfirmed,
// paid 0 when the address paid itself;
// errors are a short plain text with status 400 (bad input), 404 (no such transaction) or 503 (try again later)
function tipFail(res, status, text) {
	res.status(status).type("text/plain").send(text);
}

// one transaction as the node answers it: rpc layer of the explorer hands on null for any error of the node, the tip check
// must tell "no such transaction" (code -5, the hub ends its check) from "try again" (node busy, warming up, no connection)
async function nodeTransaction(txid) {
	if (!global.rpcConnected || !global.rpcClient) {
		return {retry:"No RPC connection"};
	}

	const answer = await global.rpcClient.request("getrawtransaction", [txid, 1]);

	if (answer && answer.error) {
		return (answer.error.code === -5) ? {missing:true} : {retry:String(answer.error.message || "Node error").substring(0, 200)};
	}

	if (!answer || !answer.result || !Array.isArray(answer.result.vout)) {
		return {retry:"Empty answer of node"};
	}

	return {tx:answer.result};
}

router.get("/tip/:address/:txid", async (req, res) => {
	const info = addressInfo(String(req.params.address));
	const txid = String(req.params.txid);

	if (!info) {
		tipFail(res, 400, "Invalid address");

		return;
	}

	if (!/^[0-9a-f]{64}$/.test(txid)) {
		tipFail(res, 400, "Invalid transaction id");

		return;
	}

	let found = null;

	try {
		found = await nodeTransaction(txid);

	} catch (err) {
		utils.logError("walletApi.tip", err);

		tipFail(res, 503, errorText(err));

		return;
	}

	if (found.missing) { // note: node knows it neither in a block nor in mempool
		tipFail(res, 404, "Transaction not found");

		return;
	}

	if (found.retry) {
		tipFail(res, 503, found.retry);

		return;
	}

	const tx = found.tx;
	let paid = 0;

	// note: a payment of the address itself brings it nothing, its own coins and change only come back; same rule as incomingOf,
	// a wallet signs all inputs of a payment with one key, so the first input tells who paid
	let own = false;
	const first = Array.isArray(tx.vin) ? tx.vin[0] : null;

	if (first && !first.coinbase) {
		let prev = null;

		try {
			prev = await nodeTransaction(first.txid);

		} catch (err) {
			prev = {retry:errorText(err)};
		}

		// note: unknown payer is no answer, hub asks again; it must never count an own payment as one of somebody else
		if (!prev.tx) {
			utils.logError("walletApi.tip.input", prev.retry || "Earlier transaction not found");

			tipFail(res, 503, "Earlier transaction can not be read");

			return;
		}

		const prevTx = prev.tx;
		const prevOut = prevTx.vout[first.vout];
		own = !!prevOut && prevOut.scriptPubKey && utils.getVoutAddresses(prevOut).includes(info.address);
	}

	if (!own) {
		tx.vout.forEach(vout => {
			if (vout.scriptPubKey && utils.getVoutAddresses(vout).includes(info.address)) {
				paid += toSats(vout.value);
			}
		});
	}

	const confirmations = (tx.confirmations > 0) ? Math.floor(tx.confirmations) : 0;
	const time = (confirmations > 0) ? Math.floor(tx.blocktime || tx.time || 0) : 0;
	const memo = memoOf(tx) || "-";

	res.type("text/plain").send(`${confirmations} ${Math.round(paid)} ${time} ${memo}`);
});

// send a signed transaction: body {"hex": "..."}; the node checks it and answers with its txid or the reason
router.post("/tx", async (req, res) => {
	const hex = (req.body && typeof req.body.hex === "string") ? req.body.hex.trim() : "";
	if (hex.length > maxTxHexLength) {
		fail(res, 400, `Transaction is too large, at most ${maxTxHexLength / 2} bytes.`);

		return;
	}

	if (hex.length == 0 || hex.length % 2 != 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
		fail(res, 400, "Body must be JSON {\"hex\": \"<signed transaction in hex>\"}.");

		return;
	}

	// note: anybody can pass on a transaction from mempool, the transfers page must not show it as this sender's payment
	let known = false;

	try {
		known = await electrumAddressApi.knowsTransaction(bitcoinjs.Transaction.fromHex(hex).getId());

	} catch (err) {
		// hex that is no transaction, the node refuses it below
	}

	try {
		const txid = await electrumAddressApi.broadcastTransaction(hex);

		res.json({success:true, txid:txid});

		walletSends.record(req.ip, req.get("user-agent"), hex, txid, null, known);

	} catch (err) {
		if (nodeRefused(err)) {
			// a rejected transaction is the client's problem (fee too low, already spent...), not a server error
			fail(res, 400, errorText(err));

			walletSends.record(req.ip, req.get("user-agent"), hex, null, errorText(err));

		} else {
			// note: lost connection, busy or no answer in time: the node may have it, client must not send other coins at once
			fail(res, 503, "Explorer did not get an answer from the node, the transaction may have been sent: " + errorText(err));

			walletSends.record(req.ip, req.get("user-agent"), hex, null, "Outcome unknown: " + errorText(err));
		}
	}
});

router.use((req, res) => {
	fail(res, 404, "Not found");
});

// e.g. a body that is not valid JSON (400) or too large (413)
router.use((err, req, res, next) => {
	const status = (err && err.status >= 400 && err.status < 500) ? err.status : 500;

	fail(res, status, status == 413 ? "Body too large" : (status < 500 ? "Bad request" : "Request failed."));
});

module.exports = router;
