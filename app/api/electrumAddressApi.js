"use strict";

const debug = require("debug");
const debugLog = debug("btcexp:electrum");

const config = require("./../config.js");
const coins = require("../coins.js");
const utils = require("../utils.js");
const sha256 = require("crypto-js/sha256");
const hexEnc = require("crypto-js/enc-hex");
 
const coinConfig = coins[config.coin];
const statTracker = require("../statTracker.js");

global.net = require('net');
global.tls = require('tls');

const ElectrumClient = require('electrum-client');

const electrumClients = [];

global.electrumStats = {
	base: {
		connect: { count: 0, firstSeenAt: null, lastSeenAt: null },
		disconnect: { count: 0, firstSeenAt: null, lastSeenAt: null },
		error: { count: 0, firstSeenAt: null, lastSeenAt: null }
	},
	rpc: {}
};

const noConnectionsErrorText = "No Electrum connection available. This could mean that the connection was lost or that the Electrum server is processing transactions and therefore not accepting requests. This tool will try to reconnect. If you manage your own Electrum server you may want to check your server's logs.";


function connectToServers() {
	return new Promise(function(resolve, reject) {
		var promises = [];

		for (let i = 0; i < config.electrumServers.length; i++) {
			var { host, port, protocol } = config.electrumServers[i];

			promises.push(connectToServer(host, port, protocol));
		}

		Promise.all(promises).then(function() {
			resolve();

		}).catch(function(err) {
			utils.logError("120387rygxx231gwe40", err);

			reject(err);
		});
	});
}

function connectToServer(host, port, protocol) {
	return new Promise(function(resolve, reject) {
		// default protocol is 'tcp' if port is 50001, which is the default unencrypted port for electrum
		var defaultProtocol = port === 50001 ? 'tcp' : 'tls';

		var electrumConfig = { client:"fdcx-explorer", version:"1.4" };
		var electrumPersistencePolicy = { retryPeriod: 10000, maxRetry: 1000, callback: null };

		var onConnect = function(client, versionInfo) {
			debugLog(`Connected to Electrum Server @ ${host}:${port} (${JSON.stringify(versionInfo)})`);

			global.electrumStats.base.connect.count++;
			global.electrumStats.base.connect.lastSeenAt = new Date();

			if (global.electrumStats.base.connect.firstSeenAt == null) {
				global.electrumStats.base.connect.firstSeenAt = new Date();
			}

			statTracker.trackEvent("electrum.connected");

			electrumClients.push(client);

			resolve();
		};

		var onClose = function(client) {
			debugLog(`Disconnected from Electrum Server @ ${host}:${port}`);

			global.electrumStats.base.disconnect.count++;
			global.electrumStats.base.disconnect.lastSeenAt = new Date();

			if (global.electrumStats.base.disconnect.firstSeenAt == null) {
				global.electrumStats.base.disconnect.firstSeenAt = new Date();
			}

			statTracker.trackEvent("electrum.disconnected");

			let index = electrumClients.indexOf(client);

			if (index > -1) {
				electrumClients.splice(index, 1);
			}
		};

		var onError = function(err) {
			debugLog(`Electrum error: ${JSON.stringify(err)}`);

			global.electrumStats.base.error.count++;
			global.electrumStats.base.error.lastSeenAt = new Date();

			if (global.electrumStats.base.error.firstSeenAt == null) {
				global.electrumStats.base.error.firstSeenAt = new Date();
			}

			statTracker.trackEvent("electrum.connection-error");

			utils.logError("937gf47dsyde", err, {host:host, port:port, protocol:protocol});
		};

		var onLog = function(str) {
			debugLog(str);
		};

		var electrumCallbacks = {
			onConnect: onConnect,
			onClose: onClose,
			onError: onError,
			onLog: onLog
		};

		var electrumClient = new ElectrumClient(port, host, protocol || defaultProtocol, null, electrumCallbacks);
		
		electrumClient.initElectrum(electrumConfig, electrumPersistencePolicy).then(function() {
			// success handled by onConnect callback

		}).catch(function(err) {
			debugLog(`Error connecting to Electrum Server @ ${host}:${port}`);

			reject(err);
		});
	});
}

function runOnServer(electrumClient, f) {
	return new Promise(function(resolve, reject) {
		f(electrumClient).then(function(result) {
			resolve({result:result, server:electrumClient.host});
			
		}).catch(function(err) {
			utils.logError("ElectrumServerError", err, {host:electrumClient.host, port:electrumClient.port});

			reject(err);
		});
	});
}

function runOnAllServers(f) {
	return new Promise(function(resolve, reject) {
		var promises = [];

		for (let i = 0; i < electrumClients.length; i++) {
			promises.push(runOnServer(electrumClients[i], f));
		}

		Promise.all(promises).then(function(results) {
			resolve(results);

		}).catch(function(err) {
			reject(err);
		});
	});
}

function getAddressDetails(address, scriptPubkey, sort, limit, offset) {
	return new Promise(function(resolve, reject) {
		if (electrumClients.length == 0) {
			reject({error: "No Electrum Server Connection", userText: noConnectionsErrorText});

			return;
		}

		var addrScripthash = hexEnc.stringify(sha256(hexEnc.parse(scriptPubkey)));
		addrScripthash = addrScripthash.match(/.{2}/g).reverse().join("");

		var promises = [];

		var txidData = null;
		var balanceData = null;

		promises.push(new Promise(function(resolve2, reject2) {
			getAddressTxids(addrScripthash).then(function(result) {
				txidData = result.result;

				resolve2();

			}).catch(function(err) {
				err.userData = {address:address, sort:sort, limit:limit, offset:offset};

				utils.logError("2397wgs0sgse", err);

				reject2(err);
			});
		}));

		promises.push(new Promise(function(resolve2, reject2) {
			getAddressBalance(addrScripthash).then(function(result) {
				balanceData = result.result;

				resolve2();
				
			}).catch(function(err) {
				err.userData = {address:address, sort:sort, limit:limit, offset:offset};

				utils.logError("21307ws70sg", err);

				reject2(err);
			});
		}));

		Promise.all(promises.map(utils.reflectPromise)).then(function(results) {
			var addressDetails = {};

			if (txidData) {
				addressDetails.txCount = txidData.length;

				addressDetails.txids = [];
				addressDetails.blockHeightsByTxid = {};

				if (sort == "desc") {
					txidData.reverse();
				}

				for (let i = offset; i < Math.min(txidData.length, limit + offset); i++) {
					addressDetails.txids.push(txidData[i].tx_hash);
					addressDetails.blockHeightsByTxid[txidData[i].tx_hash] = txidData[i].height;
				}
			}

			if (balanceData) {
				addressDetails.balanceSat = balanceData.confirmed;

				if (balanceData.unconfirmed) {
					addressDetails.unconfirmedBalanceSat = balanceData.unconfirmed;
				}
			}

			var errors = [];
			var errorStrs = [];
			results.forEach(function(x) {
				if (x.status == "rejected" && !errorStrs.includes(JSON.stringify(x))) {
					errors.push(x);
					errorStrs.push(JSON.stringify(x));
				}
			});

			resolve({addressDetails:addressDetails, errors:errors});
		});
	});
}

function getAddressTxids(addrScripthash) {
	return new Promise(function(resolve, reject) {
		var startTime = new Date().getTime();

		runOnAllServers(function(electrumClient) {
			return electrumClient.blockchainScripthash_getHistory(addrScripthash);

		}).then(function(results) {
			debugLog(`getAddressTxids=${utils.ellipsize(JSON.stringify(results), 200)}`);

			logStats("blockchainScripthash_getHistory", new Date().getTime() - startTime, true);

			if (addrScripthash == coinConfig.genesisCoinbaseOutputAddressScripthash) {
				for (let i = 0; i < results.length; i++) {
					results[i].result.unshift({tx_hash:coinConfig.genesisCoinbaseTransactionIdsByNetwork[global.activeBlockchain], height:0});
				}
			}

			var first = results[0];
			var done = false;

			for (let i = 1; i < results.length; i++) {
				if (results[i].length != first.length) {
					resolve({conflictedResults:results});

					done = true;
				}
			}

			if (!done) {
				resolve(results[0]);
			}
		}).catch(function(err) {
			logStats("blockchainScripthash_getHistory", new Date().getTime() - startTime, false);

			reject(err);
		});
	});
}

function getAddressBalance(addrScripthash) {
	return new Promise(function(resolve, reject) {
		var startTime = new Date().getTime();

		runOnAllServers(function(electrumClient) {
			return electrumClient.blockchainScripthash_getBalance(addrScripthash);

		}).then(function(results) {
			debugLog(`getAddressBalance=${JSON.stringify(results)}`);

			logStats("blockchainScripthash_getBalance", new Date().getTime() - startTime, true);

			if (addrScripthash == coinConfig.genesisCoinbaseOutputAddressScripthash) {
				for (let i = 0; i < results.length; i++) {
					var coinbaseBlockReward = coinConfig.blockRewardFunction(0, global.activeBlockchain);
					
					results[i].result.confirmed += (coinbaseBlockReward * coinConfig.baseCurrencyUnit.multiplier);
				}
			}

			var first = results[0];
			var done = false;

			for (let i = 1; i < results.length; i++) {
				if (results[i].confirmed != first.confirmed) {
					resolve({conflictedResults:results});

					done = true;
				}
			}

			if (!done) {
				resolve(results[0]);
			}
		}).catch(function(err) {
			logStats("blockchainScripthash_getBalance", new Date().getTime() - startTime, false);

			reject(err);
		});
	});
}

// Lookup the confirming block hash of a given txid. This only works with Electrs.
// https://github.com/romanz/electrs/commit/a0a3d4f9392e21f9e92fdc274c88fed6d0634794
function lookupTxBlockHash(txid) {
	if (electrumClients.length == 0) {
		return Promise.reject({ error: "No Electrum Server Connection", userText: noConnectionsErrorText });
	}

	return runOnAllServers(function(electrumClient) {
		return electrumClient.request('blockchain.transaction.get_confirmed_blockhash', [txid]);
	}).then(function(results) {
		var blockhash = results[0].result;
		if (results.slice(1).every(({ result }) => result == blockhash)) {
			return blockhash;
		} else {
			return Promise.reject({conflictedResults:results});
		}
	});
}

// Wallet calls (routes/walletApiRouter.js): one request to the first connected server, by script hash.

function firstClient() {
	if (electrumClients.length == 0) {
		return Promise.reject({error: "No Electrum Server Connection", userText: noConnectionsErrorText});
	}

	return Promise.resolve(electrumClients[0]);
}

// At most this many wallet calls run on Electrum at once, the rest wait in order, so a burst can not flood it.
const maxInFlight = 16;
const maxWaiting = 2000; // more waiting calls are refused at once
let inFlight = 0;
const waiting = [];

function takeSlot() {
	if (inFlight < maxInFlight) {
		inFlight++;

		return Promise.resolve();
	}

	if (waiting.length >= maxWaiting) {
		return Promise.reject({error: "Explorer is busy, try again later."});
	}

	return new Promise((resolve) => waiting.push(resolve));
}

function giveSlot() {
	const next = waiting.shift();

	if (next) {
		next(); // note: slot goes on to the next call, count stays
	} else {
		inFlight--;
	}
}

// Electrum client has no time limit of its own, a hung connection would keep a slot forever. After the limit the
// slot is free again and the call fails; for a send that means its outcome is unknown.
const requestTimeoutMs = 30 * 1000;

function timedRequest(cmd, f) {
	return takeSlot().then(function() {
		const startTime = new Date().getTime();
		let released = false;

		const release = function() {
			if (!released) {
				released = true;
				giveSlot();
			}
		};

		const call = firstClient().then(f).then(function(result) {
			logStats(cmd, new Date().getTime() - startTime, true);

			return result;

		}).catch(function(err) {
			logStats(cmd, new Date().getTime() - startTime, false);

			throw err;
		});

		const timeout = new Promise(function(resolve, reject) {
			const timer = setTimeout(() => reject({error: "Electrum server did not answer in time."}), requestTimeoutMs);

			call.then(() => clearTimeout(timer), () => clearTimeout(timer));
		});

		return Promise.race([call, timeout]).finally(release);
	});
}

// Balance and history of one address are kept 10 s, many clients asking for the same one cost one call. The answer
// is shared, callers must not change it. Unspent outputs are never kept: a payment must not use coins already spent.
const shortCacheMs = 10 * 1000;
const shortCacheMax = 10000;
const shortCache = new Map(); // "call:scripthash" -> {at, promise}, oldest first

function shortCached(cmd, scripthash, f) {
	const key = cmd + ":" + scripthash;
	const now = Date.now();
	const hit = shortCache.get(key);

	if (hit && (now - hit.at < shortCacheMs)) {
		return hit.promise;
	}

	if (hit) {
		shortCache.delete(key);
	}

	while (shortCache.size >= shortCacheMax) {
		shortCache.delete(shortCache.keys().next().value);
	}

	const promise = timedRequest(cmd, f).catch(function(err) {
		const kept = shortCache.get(key);

		if (kept && (kept.promise === promise)) { // note: a failed answer is not kept
			shortCache.delete(key);
		}

		throw err;
	});

	shortCache.set(key, {at:now, promise:promise});

	return promise;
}

// unspent outputs: [{tx_hash, tx_pos, height (0 = unconfirmed), value (smallest unit)}]
function getScripthashUnspent(scripthash) {
	return timedRequest("blockchainScripthash_listunspent", (client) => client.blockchainScripthash_listunspent(scripthash));
}

// {confirmed, unconfirmed} in the smallest unit
function getScripthashBalance(scripthash) {
	return shortCached("blockchainScripthash_getBalance", scripthash, (client) => client.blockchainScripthash_getBalance(scripthash));
}

// [{tx_hash, height}]
function getScripthashHistory(scripthash) {
	return shortCached("blockchainScripthash_getHistory", scripthash, (client) => client.blockchainScripthash_getHistory(scripthash));
}

// true when the server has this transaction already, in mempool or in a block; any failure counts as not known
function knowsTransaction(txid) {
	return timedRequest("blockchainTransaction_get", (client) => client.blockchainTransaction_get(txid, false)).then(() => true, () => false);
}

// the node checks the transaction; resolves with its txid, rejects with the node's reason
function broadcastTransaction(txHex) {
	return timedRequest("blockchainTransaction_broadcast", (client) => client.blockchainTransaction_broadcast(txHex));
}

function logStats(cmd, dt, success) {
	if (!global.electrumStats.rpc[cmd]) {
		global.electrumStats.rpc[cmd] = {count:0, time:0, successes:0, failures:0};
	}

	global.electrumStats.rpc[cmd].count++;
	global.electrumStats.rpc[cmd].time += dt;

	statTracker.trackPerformance(`electrum.${cmd}`, dt);
	statTracker.trackPerformance(`electrum.*`, dt);

	if (success) {
		global.electrumStats.rpc[cmd].successes++;
		statTracker.trackEvent(`electrum-result.${cmd}.success`);
		statTracker.trackEvent(`electrum-result.*.success`);

	} else {
		global.electrumStats.rpc[cmd].failures++;
		statTracker.trackEvent(`electrum-result.${cmd}.failure`);
		statTracker.trackEvent(`electrum-result.*.failure`);
	}
}

// a server is connected now; persistence of the client reconnects only after a first connect, so startup keeps trying until this is true
function hasConnection() {
	return electrumClients.length > 0;
}

module.exports = {
	connectToServers: connectToServers,
	hasConnection: hasConnection,
	getAddressDetails: getAddressDetails,
	lookupTxBlockHash: lookupTxBlockHash,
	getScripthashUnspent: getScripthashUnspent,
	getScripthashBalance: getScripthashBalance,
	getScripthashHistory: getScripthashHistory,
	knowsTransaction: knowsTransaction,
	broadcastTransaction: broadcastTransaction,
};

