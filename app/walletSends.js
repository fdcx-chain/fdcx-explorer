"use strict";

// Sends of the FearDC wallet API (POST /api/wallet/tx) with the sender's IP, for the admin page "Latest transfers".
// Kept in memory only and never written to disk or logs: a restart clears it. Balance and history requests are not
// kept, only sends, so receiving-only wallet users never get tied to an IP.

const bitcoinjs = require('bitcoinjs-lib');
const Decimal = require("decimal.js");
const { ipKeyGenerator } = require("express-rate-limit");

const utils = require("./utils.js");
const coreApi = require("./api/coreApi.js");

// Successful and failed sends are kept apart, so failures can never push real sends out. A transaction sent again
// (also somebody else's from the mempool) updates its row, so only many different valid transactions fill the list.
// One sender keeps at most a few failures (IPv6 per /56, like the rate limits), so one sender can not fill that list either.
const maxSends = 500;
const maxFailed = 200;
const maxFailedPerIp = 20;
const maxOutputs = 20;    // outputs shown per send, the rest is counted
const maxTextLength = 200;

const sends = []; // successful, newest first
const failed = []; // newest first

function cut(text) {
	return String(text || "").substring(0, maxTextLength);
}

// only "FearDC/<version>" of the user agent, the rest can be any text the sender likes
function clientOf(userAgent) {
	const match = /^FearDC\/[0-9A-Za-z.]{1,24}/.exec(String(userAgent || ""));

	return match ? match[0] : "?";
}

// witness version 2 to 16 (OP_2..OP_16 and one push of 2 to 40 bytes): not in use, bitcoinjs would write a long
// warning to the log for each one, so such an output is shown without address
function futureSegwit(script) {
	return (script.length >= 4) && (script.length <= 42) && (script[0] >= 0x52) && (script[0] <= 0x60) && (script[1] == script.length - 2);
}

function outputsOf(tx) {
	return tx.outs.slice(0, maxOutputs).map(out => {
		let address = null;

		try {
			if (!futureSegwit(out.script)) {
				address = bitcoinjs.address.fromOutputScript(out.script, utils.addressNetwork());
			}

		} catch (err) {
			// a script without address (OP_RETURN and the like)
		}

		return {address:address, value:new Decimal(out.value).dividedBy(1e8).toString()};
	});
}

// address that paid the first input, looked up after the answer went out
async function fillFrom(send, tx) {
	try {
		const input = tx.ins[0];
		const prevTxid = Buffer.from(input.hash).reverse().toString("hex");
		const prevTx = await coreApi.getRawTransaction(prevTxid);
		const prevOut = prevTx && prevTx.vout[input.index];

		if (prevOut) {
			const addresses = utils.getVoutAddresses(prevOut);

			send.from = addresses.length > 0 ? addresses[0] : null;
			send.fromValue = String(prevOut.value);
		}

	} catch (err) {
		send.from = null;
	}
}

// ip, user agent, transaction hex, the txid or the node's reason for refusing, and whether the node had it before
// (then the sender only passed on somebody's transaction, it is not its payment)
function record(ip, userAgent, hex, txid, error, known) {
	const now = new Date();

	if (!error && txid) {
		const pos = sends.findIndex(old => old.txid == txid);

		if (pos >= 0) { // note: same transaction again, its row moves up, nothing is pushed out
			const old = sends[pos];
			old.count++;
			old.lastTime = now;
			old.lastIp = cut(ip);
			old.lastClient = clientOf(userAgent);
			sends.splice(pos, 1);
			sends.unshift(old);

			return;
		}
	}

	const send = {
		time: now,
		ip: cut(ip),
		client: clientOf(userAgent),
		ok: !error,
		known: !error && !!known,
		txid: txid ? cut(txid) : null,
		error: error ? cut(error) : null,
		count: 1,
		lastTime: null,
		lastIp: null,
		lastClient: null,
		outputs: [],
		outputCount: 0,
		inputCount: 0,
		from: null,
		fromValue: null
	};

	let tx = null;

	try {
		tx = bitcoinjs.Transaction.fromHex(hex);
		send.outputs = outputsOf(tx);
		send.outputCount = tx.outs.length;
		send.inputCount = tx.ins.length;

	} catch (err) {
		send.error = send.error || "Transaction can not be read";
	}

	if (send.ok) {
		sends.unshift(send);

		if (sends.length > maxSends) {
			sends.length = maxSends;
		}

	} else {
		// note: sender of a failure is its /56 for IPv6, one address of a range is no other sender
		send.sender = ipKeyGenerator(String(ip || ""), 56);
		failed.unshift(send);

		// note: oldest failure of this sender goes when it has too many
		if (failed.filter(old => old.sender == send.sender).length > maxFailedPerIp) {
			for (let pos = failed.length - 1; pos >= 0; pos--) {
				if (failed[pos].sender == send.sender) {
					failed.splice(pos, 1);
					break;
				}
			}
		}

		if (failed.length > maxFailed) {
			failed.length = maxFailed;
		}
	}

	// note: from of a failed send is not looked up, its inputs can be anybody's
	if (send.ok && tx && tx.ins.length > 0) {
		fillFrom(send, tx);
	}
}

function getSends() {
	return sends;
}

function getFailed() {
	return failed;
}

module.exports = {
	record: record,
	getSends: getSends,
	getFailed: getFailed,
	maxSends: maxSends,
	maxFailed: maxFailed,
	maxFailedPerIp: maxFailedPerIp
};
