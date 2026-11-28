"use strict";

const debug = require("debug");
const debugLog = debug("btcexp:router");

const fs = require('fs');
const path = require('path');
const v8 = require('v8');

const express = require('express');
const router = express.Router();
const util = require('util');
const moment = require('moment');
const qrcode = require('qrcode');
const bitcoinjs = require('bitcoinjs-lib');
const sha256 = require("crypto-js/sha256");
const hexEnc = require("crypto-js/enc-hex");
const Decimal = require("decimal.js");


const utils = require('./../app/utils.js');
const coins = require("./../app/coins.js");
const config = require("./../app/config.js");
const coreApi = require("./../app/api/coreApi.js");
const addressApi = require("./../app/api/addressApi.js");


const statTracker = require("./../app/statTracker.js");
const appStats = require("./../app/appStats.js");

const adminOnly = require("./../app/adminAuth.js");
const walletSends = require("./../app/walletSends.js");


// the admin pages show server internals (memory, RPC + error stats, request log, OS stats)
router.use(adminOnly);


router.get("/dashboard", function(req, res, next) {
	res.locals.appStartTime = global.appStartTime;
	res.locals.memstats = v8.getHeapStatistics();
	res.locals.rpcStats = global.rpcStats;
	res.locals.electrumStats = global.electrumStats;
	res.locals.cacheStats = global.cacheStats;
	res.locals.errorStats = global.errorStats;
	res.locals.appEventStats = global.appEventStats;

	res.locals.cacheSizes = {
		misc: {
			size: global.miscLruCache.size,
			itemCount: global.miscLruCache.itemCount
		},
		block: {
			size: global.blockLruCache.size,
			itemCount: global.blockLruCache.itemCount
		},
		tx: {
			size: global.txLruCache.size,
			itemCount: global.txLruCache.itemCount
		},
		mining: {
			size: global.miningSummaryLruCache.size,
			itemCount: global.miningSummaryLruCache.itemCount
		}
	};

	res.locals.appConfig = {
		privacyMode: config.privacyMode,
		slowDeviceMode: config.slowDeviceMode,
		demoSite: config.demoSite,
		rpcConcurrency: config.rpcConcurrency,
		addressApi: config.addressApi,
		ipStackComApiAccessKey: !!config.credentials.ipStackComApiAccessKey,
		mapBoxComApiAccessKey: !!config.credentials.mapBoxComApiAccessKey,
		redisCache: !!config.redisUrl,
		noInmemoryRpcCache: config.noInmemoryRpcCache
	};

	res.render("admin/dashboard");

	next();
});

router.get("/os-stats", function(req, res, next) {
	res.locals.appStats = appStats.getAllAppStats();
	res.locals.appStatNames = appStats.statNames;
	

	res.render("admin/os-stats");

	next();
});

// sends of the FearDC wallet API with sender IP, memory only (app/walletSends.js)
router.get("/transfers", function(req, res, next) {
	res.locals.sends = walletSends.getSends();
	res.locals.failed = walletSends.getFailed();
	res.locals.maxSends = walletSends.maxSends;
	res.locals.maxFailed = walletSends.maxFailed;
	res.locals.maxFailedPerIp = walletSends.maxFailedPerIp;

	res.render("admin/transfers");

	next();
});

router.get("/perf-log", function(req, res, next) {
	res.locals.perfLog = utils.perfLog;

	res.render("admin/perf-log");

	next();
});


router.get("/app-stats", function(req, res, next) {
	res.locals.stats = statTracker.currentStats();
	
	
	res.locals.performanceStats = [];
	for (const [key, value] of Object.entries(res.locals.stats.performance)) {
		res.locals.performanceStats.push([key, value]);
	}

	res.locals.performanceStats.sort((a, b) => {
		return a[0].localeCompare(b[0]);
	});


	res.locals.eventStats = [];
	for (const [key, value] of Object.entries(res.locals.stats.event)) {
		res.locals.eventStats.push([key, value]);
	}

	res.locals.eventStats.sort((a, b) => {
		return a[0].localeCompare(b[0]);
	});


	res.locals.valueStats = [];
	for (const [key, value] of Object.entries(res.locals.stats.value)) {
		res.locals.valueStats.push([key, value]);
	}

	res.locals.valueStats.sort((a, b) => {
		return a[0].localeCompare(b[0]);
	});
	

	res.render("admin/app-stats");

	next();
});


router.get('/heapdump', (req, res) => {
	const ip = req.ip; // note: client address after trust proxy, a header alone can not make it local

	debugLog(`Heap dump requested...`);

	if ((ip == "127.0.0.1") || (ip == "::1") || (ip == "::ffff:127.0.0.1")) {
		// note: one file in the cache folder (the app root is read-only), a new dump replaces the last one, so dumps never pile up
		const filename = path.join(config.filesystemCacheDir, "heapDump.heapsnapshot");

		try {
			if (!fs.existsSync(config.filesystemCacheDir)) {
				fs.mkdirSync(config.filesystemCacheDir);
			}

		} catch (err) {
			res.status(500).send({msg: "Cache folder can not be made: " + err.message});

			return;
		}

		const fileStream = fs.createWriteStream(filename);

		fileStream.on("error", (err) => {
			utils.logError("heapDumpWrite", err, {filename:filename});

			if (!res.headersSent) {
				res.status(500).send({msg: "Heap dump could not be written: " + err.message});
			}
		});

		fileStream.on("finish", () => {
			debugLog("Heap dump written to", filename);

			if (!res.headersSent) {
				res.status(200).send({msg: "successfully took a heap dump", file: filename});
			}
		});

		v8.getHeapSnapshot().pipe(fileStream);

	} else {
		res.status(404).send("Not found.");
	}
});



module.exports = router;
