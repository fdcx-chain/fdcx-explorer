"use strict";

// Cost limit of the calls that fan out into many Electrum and node calls: the FearDC wallet calls (one request can
// make 100 of them) and the xpub search (three per address it checks). The general data limit counts requests,
// this counts their work. Each visitor (IPv6 per /56, like the other limits) has this much per rate limit window,
// all those calls share it; a FearDC that polls one address every 30 s uses about 90 in 15 minutes, so 20 of them
// fit behind one IP address (a household, an office, a mobile carrier's shared IPv4). It is about 2 calls per
// second for one IP; the 16 Electrum calls at once of all visitors together keep the server safe from many IPs.

const { ipKeyGenerator } = require("express-rate-limit");

const config = require("./config.js");

const costBudget = 1800;
const costWindowMs = Number(config.rateLimiting.windowMinutes) * 60 * 1000;
const costSpent = new Map(); // visitor -> {resetAt, used}, in the order their windows started
const maxVisitors = 100000;  // entries kept (about 10 MB), the oldest window goes first
let costPruneAt = 0;

function entryOf(req, now) {
	if (now >= costPruneAt) {
		for (const [key, entry] of costSpent) {
			if (now >= entry.resetAt) {
				costSpent.delete(key);
			}
		}

		costPruneAt = now + 60 * 1000;
	}

	const key = ipKeyGenerator(req.ip || "", 56);
	let entry = costSpent.get(key);

	if (!entry || now >= entry.resetAt) {
		// note: a new window goes to the end, so the first entry is always the oldest one
		costSpent.delete(key);

		while (costSpent.size >= maxVisitors) {
			costSpent.delete(costSpent.keys().next().value);
		}

		entry = {resetAt:now + costWindowMs, used:0};
		costSpent.set(key, entry);
	}

	return entry;
}

// takes cost units of the visitor's budget: true when they were left, false (nothing taken) when not
function spend(req, cost) {
	if (!(costWindowMs > 0)) { // note: rate limiting turned off (-1)
		return true;
	}

	const entry = entryOf(req, Date.now());

	if (entry.used + cost > costBudget) {
		return false;
	}

	entry.used += cost;

	return true;
}

// seconds until the visitor's budget is full again, for a Retry-After header
function retryAfter(req) {
	if (!(costWindowMs > 0)) {
		return 0;
	}

	const now = Date.now();

	return Math.max(1, Math.ceil((entryOf(req, now).resetAt - now) / 1000));
}

module.exports = {
	spend: spend,
	retryAfter: retryAfter
};
