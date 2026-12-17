"use strict";

// Builds of summaries that read many blocks or the whole mempool (mining, mempool, predicted blocks, the public
// miner summary): at most maxRunningBuilds at the same time, all kinds and routes together, and one of each visitor
// (IPv6 per /56, like the rate limits), so one visitor can not keep all builds busy.

const { ipKeyGenerator } = require("express-rate-limit");

const maxRunningBuilds = 3;
let runningBuilds = 0;
const buildingVisitors = new Set();

// the visitor (to pass to done() when finished), or null when the build may not start now
function tryStart(req) {
	const visitor = ipKeyGenerator(req.ip || "", 56);

	if (runningBuilds >= maxRunningBuilds || buildingVisitors.has(visitor)) {
		return null;
	}

	runningBuilds++;
	buildingVisitors.add(visitor);

	return visitor;
}

function done(visitor) {
	runningBuilds = Math.max(0, runningBuilds - 1);
	buildingVisitors.delete(visitor);
}

module.exports = {
	tryStart: tryStart,
	done: done
};
