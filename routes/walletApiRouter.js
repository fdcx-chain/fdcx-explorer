"use strict";

// Wallet calls for the FearDC light wallet, under /api/wallet/. They answer only the FearDC user agent
// ("FearDC/<version>"), anything else gets 403: a filter that keeps browsers, bots and other wallets off,
// not a lock (a user agent can be copied). The real limits are the API rate limit, the bounded input
// below, and the node checking every transaction sent.
//
// Mounted in app.js before the session and CSRF middleware: these requests carry no browser session, so
// they create none and need no CSRF token. app.js skips its body parsers here, the router parses its own
// body, so a broken or oversized one gets a JSON error too. Every answer is JSON.

const express = require('express');
const bodyParser = require('body-parser');
const router = express.Router();
const crypto = require("crypto");
const bitcoinjs = require('bitcoinjs-lib');
const ecc = require('tiny-secp256k1');

const utils = require('./../app/utils.js');
const config = require("./../app/config.js");
const electrumAddressApi = require("./../app/api/electrumAddressApi.js");

// taproot (bech32m) addresses need the curve library to turn into scripts
bitcoinjs.initEccLib(ecc);

const maxAddresses = 50;         // addresses per request (each costs two Electrum calls)
const maxTxHexLength = 100000;   // hex characters of a signed transaction (50 KB, a wallet payment is far smaller)

const userAgentRegex = /^FearDC\/[0-9]/;

function fail(res, status, error) {
	res.status(status).json({success:false, error:error});
}

// the Electrum script hash of an address of the active chain, or null when it is not a valid address
function scripthashOf(address) {
	try {
		const script = bitcoinjs.address.toOutputScript(address, utils.addressNetwork());

		return crypto.createHash("sha256").update(script).digest().reverse().toString("hex");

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


router.use((req, res, next) => {
	if (!userAgentRegex.test(req.get("user-agent") || "")) {
		fail(res, 403, "Forbidden");

		return;
	}

	if (!config.addressApi) {
		fail(res, 503, "No address index on this explorer.");

		return;
	}

	next();
});

// after the user-agent check, so others are refused before their body is read; 100 KB holds maxTxHexLength
router.use(bodyParser.json({limit: "100kb"}));

// unspent outputs of one address (to build a payment)
router.get("/utxos/:address", async (req, res) => {
	const address = String(req.params.address);
	const scripthash = scripthashOf(address);
	if (!scripthash) {
		fail(res, 400, "Invalid address");

		return;
	}

	try {
		const unspent = await electrumAddressApi.getScripthashUnspent(scripthash);

		res.json({
			success: true,
			address: address,
			utxos: unspent.map(u => ({txid:u.tx_hash, vout:u.tx_pos, value:u.value, height:u.height}))
		});

	} catch (err) {
		utils.logError("walletApi.utxos", err);

		fail(res, 503, errorText(err));
	}
});

// balance and transaction count of several addresses at once (for polling: a change means "fetch details")
router.get("/addresses/:addresses", async (req, res) => {
	const addresses = [...new Set(String(req.params.addresses).split(",").filter(a => a.length > 0))];
	if (addresses.length == 0 || addresses.length > maxAddresses) {
		fail(res, 400, `Give 1 to ${maxAddresses} addresses, separated by commas.`);

		return;
	}

	try {
		const results = await Promise.all(addresses.map(async (address) => {
			const scripthash = scripthashOf(address);
			if (!scripthash) {
				return {address:address, error:"Invalid address"};
			}

			const [balance, history] = await Promise.all([
				electrumAddressApi.getScripthashBalance(scripthash),
				electrumAddressApi.getScripthashHistory(scripthash)
			]);

			return {address:address, confirmed:balance.confirmed, unconfirmed:balance.unconfirmed, txCount:history.length};
		}));

		res.json({success:true, addresses:results});

	} catch (err) {
		utils.logError("walletApi.addresses", err);

		fail(res, 503, errorText(err));
	}
});

// send a signed transaction: body {"hex": "..."}; the node checks it and answers with its txid or the reason
router.post("/tx", async (req, res) => {
	const hex = (req.body && typeof req.body.hex === "string") ? req.body.hex.trim() : "";
	if (hex.length == 0 || hex.length > maxTxHexLength || hex.length % 2 != 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
		fail(res, 400, "Body must be JSON {\"hex\": \"<signed transaction in hex>\"}.");

		return;
	}

	try {
		const txid = await electrumAddressApi.broadcastTransaction(hex);

		res.json({success:true, txid:txid});

	} catch (err) {
		// a rejected transaction is the client's problem (fee too low, already spent...), not a server error
		fail(res, 400, errorText(err));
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
