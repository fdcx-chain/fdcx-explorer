"use strict";

// Sends of the FearDC wallet API (POST /api/wallet/tx) with the sender's IP, for the admin page "Latest transfers".
// Kept in memory only and never written to disk or logs: a restart clears it. Balance and history requests are not
// kept, only sends, so receiving-only wallet users never get tied to an IP.

const bitcoinjs = require('bitcoinjs-lib');
const Decimal = require("decimal.js");

const utils = require("./utils.js");
const coreApi = require("./api/coreApi.js");

const maxSends = 500;
const maxOutputs = 20;    // outputs shown per send, the rest is counted
const maxTextLength = 200;

const sends = []; // newest first

function cut(text) {
	return String(text || "").substring(0, maxTextLength);
}

function outputsOf(tx) {
	return tx.outs.slice(0, maxOutputs).map(out => {
		let address = null;

		try {
			address = bitcoinjs.address.fromOutputScript(out.script, utils.addressNetwork());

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

// ip, user agent, transaction hex, and the txid or the node's reason for refusing
function record(ip, userAgent, hex, txid, error) {
	const send = {
		time: new Date(),
		ip: cut(ip),
		client: cut(userAgent),
		ok: !error,
		txid: txid ? cut(txid) : null,
		error: error ? cut(error) : null,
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

	sends.unshift(send);

	if (sends.length > maxSends) {
		sends.length = maxSends;
	}

	if (tx && tx.ins.length > 0) {
		fillFrom(send, tx);
	}
}

function getAll() {
	return sends;
}

module.exports = {
	record: record,
	getAll: getAll,
	maxSends: maxSends
};
