"use strict";

const debug = require("debug");
const debugLog = debug("btcexp:router");

const express = require('express');
const router = express.Router();
const util = require('util');
const moment = require('moment');
const qrcode = require('qrcode');
const bitcoinjs = require('bitcoinjs-lib');
const sha256 = require("crypto-js/sha256");
const hexEnc = require("crypto-js/enc-hex");
const Decimal = require("decimal.js");
const markdown = require("markdown-it")();
const asyncHandler = require("express-async-handler");
const { ipKeyGenerator } = require("express-rate-limit");

const utils = require('./../app/utils.js');
const coins = require("./../app/coins.js");
const config = require("./../app/config.js");
const coreApi = require("./../app/api/coreApi.js");
const addressApi = require("./../app/api/addressApi.js");
const rpcApi = require("./../app/api/rpcApi.js");


// Bounds for visitor input on this router: every height/txid costs RPC calls, every kept result memory.
const maxListItems = 100;          // heights or txids per request (the explorer's pages send 10-15)
const maxKeptResults = 50;         // finished summaries kept per kind until fetched, oldest dropped first
const maxKeptPerVisitor = 3;       // of them one visitor's (IPv6 per /56), its own oldest dropped first
const maxRunningBuilds = 3;        // summaries being built at the same time, all kinds together
let runningBuilds = 0;
const buildingVisitors = new Set(); // visitors with a build running (IPv6 per /56, like the rate limits), one each

function heightList(param) {
	return String(param).split(",").map(x => parseInt(x)).filter(h => Number.isInteger(h) && h >= 0).slice(0, maxListItems);
}

function txidList(param) {
	return String(param).split(",").map(utils.asHash).filter(t => t.length == 64).slice(0, maxListItems);
}

// the status id the page made up (letters/digits), or null
function statusIdOf(req) {
	const id = req.query.statusId;

	return (typeof id === "string" && /^[A-Za-z0-9]{1,32}$/.test(id)) ? id : null;
}

// who kept each id of a map, in the order the ids came (object keys of digits-only ids are not in that order)
const keptOwners = new WeakMap(); // map -> Map(id -> visitor)

// keep a value under a visitor-chosen id: at most maxKeptPerVisitor ids of one visitor and maxKeptResults ids per map;
// a visitor's own oldest goes first, so one visitor can not push out the summaries of others
function keep(map, id, value, visitor) {
	let owners = keptOwners.get(map);
	if (!owners) {
		owners = new Map();
		keptOwners.set(map, owners);
	}

	if (!(id in map)) {
		const own = [...owners].filter(([, owner]) => owner === visitor).map(([ownId]) => ownId);
		const oldest = (own.length >= maxKeptPerVisitor) ? own[0] : ((owners.size >= maxKeptResults) ? owners.keys().next().value : null);

		if (oldest != null) {
			drop(map, oldest);
		}

		owners.set(id, visitor);
	}

	map[id] = value;
}

function drop(map, id) {
	delete map[id];

	const owners = keptOwners.get(map);
	if (owners) {
		owners.delete(id);
	}
}

// start a build, or answer "busy": gives the visitor (to pass to buildDone() when finished) or null when not started;
// one visitor builds one summary at a time, so one visitor can not keep all builds busy
function tryStartBuild(req, res) {
	const visitor = ipKeyGenerator(req.ip || "", 56);

	if (runningBuilds >= maxRunningBuilds || buildingVisitors.has(visitor)) {
		res.json({success:false, error:"Busy, please try again shortly."});

		return null;
	}

	runningBuilds++;
	buildingVisitors.add(visitor);

	return visitor;
}

function buildDone(visitor) {
	runningBuilds = Math.max(0, runningBuilds - 1);
	buildingVisitors.delete(visitor);
}



router.get("/blocks-by-height/:blockHeights", function(req, res, next) {
	let blockHeights = heightList(req.params.blockHeights);

	coreApi.getBlocksByHeight(blockHeights).then(function(result) {
		res.json(result);
	}).catch(next);
});

router.get("/block-headers-by-height/:blockHeights", function(req, res, next) {
	let blockHeights = heightList(req.params.blockHeights);

	coreApi.getBlockHeadersByHeight(blockHeights).then(function(result) {
		res.json(result);

		next();
	});
});

router.get("/block-stats-by-height/:blockHeights", function(req, res, next) {
	let blockHeights = heightList(req.params.blockHeights);

	coreApi.getBlocksStatsByHeight(blockHeights).then(function(result) {
		res.json(result);

		next();
	});
});

router.get("/mempool-txs/:txids", function(req, res, next) {
	let txids = txidList(req.params.txids);

	let promises = [];

	for (let i = 0; i < txids.length; i++) {
		promises.push(coreApi.getMempoolTxDetails(txids[i], false));
	}

	Promise.all(promises).then(function(results) {
		res.json(results);

		next();

	}).catch(function(err) {
		res.json({success:false, error:err});

		next();
	});
});



router.get("/difficulty-by-height/:blockHeights", asyncHandler(async (req, res, next) => {
	const blockHeights = heightList(req.params.blockHeights);

	let results = await coreApi.getDifficultyByBlockHeights(blockHeights);
	
	res.json(results);

	next();
}));



const predictedBlocksStatuses = Object.create(null);
const predictedBlocksOutputs = Object.create(null);

router.get("/predicted-blocks-status", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);
	if (statusId && predictedBlocksStatuses[statusId]) {
		res.json(predictedBlocksStatuses[statusId]);

		next();

	} else {
		res.json({});

		next();
	}
}));

router.get("/get-predicted-blocks", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);

	if (statusId && predictedBlocksOutputs[statusId]) {
		let output = predictedBlocksOutputs[statusId];
		
		res.json(output);

		next();

		drop(predictedBlocksOutputs, statusId);
		drop(predictedBlocksStatuses, statusId);

	} else {
		res.json({});

		next();
	}
}));

router.get("/build-predicted-blocks", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);
	if (!statusId) {
		res.json({success:false, error:"Missing statusId."});

		return;
	}

	const builder = tryStartBuild(req, res);
	if (builder === null) {
		return;
	}

	try {
		// long timeout
		res.connection.setTimeout(600000);

		keep(predictedBlocksStatuses, statusId, {}, builder);

		res.json({success:true, status:"started"});

		next();


		let output = await coreApi.buildPredictedBlocks(statusId, (update) => {
			keep(predictedBlocksStatuses, statusId, update, builder);
		});

		// store summary until it's retrieved via /api/get-predicted-blocks
		keep(predictedBlocksOutputs, statusId, output, builder);

	} catch (err) {
		utils.logError("329r7whegee", err);

	} finally {
		buildDone(builder);
	}
}));



const mempoolSummaryStatuses = Object.create(null);
const mempoolSummaries = Object.create(null);

router.get("/mempool-summary-status", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);
	if (statusId && mempoolSummaryStatuses[statusId]) {
		res.json(mempoolSummaryStatuses[statusId]);

		next();

	} else {
		res.json({});

		next();
	}
}));

router.get("/get-mempool-summary", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);

	if (statusId && mempoolSummaries[statusId]) {
		let summary = mempoolSummaries[statusId];
		
		res.json(summary);

		next();

		drop(mempoolSummaries, statusId);
		drop(mempoolSummaryStatuses, statusId);

	} else {
		res.writeHead(204);
		res.end("no summary for that id");

		next();
	}
}));

router.get("/build-mempool-summary", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);
	if (!statusId) {
		res.json({success:false, error:"Missing statusId."});

		return;
	}

	const builder = tryStartBuild(req, res);
	if (builder === null) {
		return;
	}

	try {
		// long timeout
		res.connection.setTimeout(600000);

		keep(mempoolSummaryStatuses, statusId, {}, builder);

		// bucket counts become array sizes
		const ageBuckets = utils.queryInt(req.query.ageBuckets, 100, 1, 200);
		const sizeBuckets = utils.queryInt(req.query.sizeBuckets, 100, 1, 200);


		let summary = await coreApi.buildMempoolSummary(statusId, ageBuckets, sizeBuckets, (update) => {
			keep(mempoolSummaryStatuses, statusId, update, builder);
		});

		// store summary until it's retrieved via /api/get-mempool-summary
		keep(mempoolSummaries, statusId, summary, builder);


		res.json({success:true, status:"started"});

		next();

	} catch (err) {
		utils.logError("329r7whegee", err);

		// this route answers after the build: the page waits for this answer
		if (!res.headersSent) {
			res.json({success:false, error:"The summary could not be built, please try again shortly."});
		}

	} finally {
		buildDone(builder);
	}
}));




const miningSummaryStatuses = Object.create(null);
const miningSummaries = Object.create(null);

router.get("/mining-summary-status", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);
	if (statusId && miningSummaryStatuses[statusId]) {
		res.json(miningSummaryStatuses[statusId]);

		next();

	} else {
		res.json({});

		next();
	}
}));

router.get("/get-mining-summary", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);

	if (statusId && miningSummaries[statusId]) {
		let summary = miningSummaries[statusId];
		
		res.json(summary);

		next();

		drop(miningSummaries, statusId);
		drop(miningSummaryStatuses, statusId);

	} else {
		res.writeHead(204);
		res.end("no summary for that id");

		next();
	}
}));

router.get("/build-mining-summary/:startBlock/:endBlock", asyncHandler(async (req, res, next) => {
	const statusId = statusIdOf(req);
	if (!statusId) {
		res.json({success:false, error:"Missing statusId."});

		return;
	}

	// at most 30 days of blocks (the page's largest range), never below the genesis block
	const range = utils.boundedBlockRange(req.params.startBlock, req.params.endBlock);
	if (!range) {
		res.json({success:false, error:"Invalid block range."});

		return;
	}

	const builder = tryStartBuild(req, res);
	if (builder === null) {
		return;
	}

	try {
		// long timeout
		res.connection.setTimeout(600000);

		keep(miningSummaryStatuses, statusId, {}, builder);

		res.json({success:true, status:"started"});

		next();



		let summary = await coreApi.buildMiningSummary(statusId, range.start, range.end, (update) => {
			keep(miningSummaryStatuses, statusId, update, builder);
		});

		// store summary until it's retrieved via /api/get-mining-summary
		keep(miningSummaries, statusId, summary, builder);

	} catch (err) {
		utils.logError("4328943ryh44", err);

		// the page polls the status: tell it the build failed
		keep(miningSummaryStatuses, statusId, {error:"The summary could not be built, please try again shortly."}, builder);

	} finally {
		buildDone(builder);
	}
}));






router.get("/mempool-tx-summaries/:txids", asyncHandler(async (req, res, next) => {
	try {
		const txids = txidList(req.params.txids);

		const promises = [];
		const results = [];

		for (let i = 0; i < txids.length; i++) {
			const txid = txids[i];
			const key = txid.substring(0, 6);

			promises.push(new Promise(async (resolve, reject) => {
				try {
					const item = await coreApi.getMempoolTxDetails(txid, false);
					const itemSummary = {
						f: item.entry.fees.modified,
						sz: item.entry.vsize ? item.entry.vsize : item.entry.size,
						af: item.entry.fees.ancestor,
						df: item.entry.fees.descendant,
						dsz: item.entry.descendantsize,
						t: item.entry.time,
						w: item.entry.weight ? item.entry.weight : item.entry.size * 4
					};

					results.push(itemSummary);
					
					resolve();

				} catch (e) {
					utils.logError("38yereghee", e);

					// resolve anyway
					resolve();
				}
			}));
		}

		await Promise.all(promises);

		res.json(results);

		next();

	} catch (err) {
		res.json({success:false, error:err});

		next();
	}
}));

router.get("/raw-tx-with-inputs/:txid", function(req, res, next) {
	let txid = utils.asHash(req.params.txid);

	let promises = [];

	promises.push(coreApi.getRawTransactionsWithInputs([txid]));

	Promise.all(promises).then(function(results) {
		res.json(results);

		next();

	}).catch(function(err) {
		res.json({success:false, error:err});

		next();
	});
});

router.get("/block-tx-summaries/:blockHash/:blockHeight/:txids", function(req, res, next) {
	let blockHash = utils.asHash(req.params.blockHash);
	let blockHeight = parseInt(req.params.blockHeight);
	let txids = txidList(req.params.txids);

	let promises = [];

	let results = [];

	promises.push(new Promise(function(resolve, reject) {
		coreApi.buildBlockAnalysisData(blockHeight, blockHash, txids, 0, results, resolve);
	}));

	Promise.all(promises).then(function() {
		res.json(results);

		next();

	}).catch(function(err) {
		res.json({success:false, error:err});

		next();
	});
});

router.get("/utils/:func/:params", function(req, res, next) {
	let func = req.params.func;
	let params = req.params.params;

	let data = null;

	if (func == "formatLargeNumber") {
		if (params.indexOf(",") > -1) {
			let parts = params.split(",");

			data = utils.formatLargeNumber(parseInt(parts[0]), utils.queryInt(parts[1], 2, 0, 20));

		} else {
			data = utils.formatLargeNumber(parseInt(params));
		}
	} else if (func == "formatCurrencyAmountInSmallestUnits") {
		let parts = params.split(",");

		// decimal places from the URL become the length of the output string: bounded
		data = utils.formatCurrencyAmountInSmallestUnits(new Decimal(parts[0]), utils.queryInt(parts[1], 0, 0, 20));

	} else {
		data = {success:false, error:`Unknown function: ${func}`};
	}

	res.json(data);

	next();
});


module.exports = router;
