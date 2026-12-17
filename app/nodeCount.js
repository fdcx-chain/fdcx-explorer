"use strict";

// Nodes of the network as this node sees them: this node and every peer that serves the chain (services
// NETWORK or NETWORK_LIMITED) are kept for 24 hours and counted per country with the free DB-IP country database.
// Only counts leave this file (/api/nodes), never addresses. The seen list and the database live in the
// file cache folder, so a restart keeps the last 24 hours.

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const readline = require("readline");
const axios = require("axios");
const debug = require("debug");

const config = require("./config.js");
const utils = require("./utils.js");
const rpcApi = require("./api/rpcApi.js");

const debugLog = debug("btcexp:nodes");

const REFRESH_MS = 5 * 60 * 1000;
const KEEP_SECS = 24 * 60 * 60;
const MAX_SEEN = 100000;                       // seen entries at most, the oldest go first
const GEO_MAX_AGE_MS = 32 * 24 * 60 * 60 * 1000; // DB-IP publishes a new file at the start of each month
const GEO_RETRY_MS = 6 * 60 * 60 * 1000;       // a failed download is tried again after this
const GEO_MAX_BYTES = 64 * 1024 * 1024;
const SUBVER_MAX = 64;
const MAX_INBOUND_PER_48 = 4;                  // IPv6 /64 networks of one /48 counted while they only connected in
const VERSIONS_SHOWN = 20;

const geoFile = path.join(config.filesystemCacheDir, "dbip-country-lite.csv.gz");
const seenFile = path.join(config.filesystemCacheDir, "nodes-seen.json");

// key (IPv4 address, IPv6 /64 prefix, hidden service name, or "self") -> {t: last seen (s), n: network,
// r: 1 once this node connected out to it (it accepts connections), v: user agent, s: 1 for this node}
let seen = new Map();
let geo = null;          // {v4s, v4e, v4c, v6s, v6e, v6c, codes, date (of the download)}
let geoLoading = false;
let geoLastTry = 0;
let summary = null;
let started = false;


function isFullNode(peer) {
	const names = peer.servicesnames || [];
	return names.includes("NETWORK") || names.includes("NETWORK_LIMITED");
}

function hostOf(addr) {
	if (addr.startsWith("[")) {
		return addr.substring(1, addr.indexOf("]"));
	}
	const colon = addr.lastIndexOf(":");
	return (colon > 0 && addr.indexOf(":") == colon) ? addr.substring(0, colon) : addr;
}

function ipv4ToInt(s) {
	const p = s.split(".");
	if (p.length != 4) {
		return null;
	}
	let n = 0;
	for (const x of p) {
		const v = Number(x);
		if (!Number.isInteger(v) || v < 0 || v > 255 || x === "") {
			return null;
		}
		n = n * 256 + v;
	}
	return n;
}

// the upper 64 bits of an IPv6 address (the network part), as a BigInt; null when it is no IPv6 address
function ipv6High(s) {
	const zone = s.indexOf("%");
	if (zone >= 0) {
		s = s.substring(0, zone);
	}
	const halves = s.split("::");
	if (halves.length > 2) {
		return null;
	}
	const part = (h) => (h === "" ? [] : h.split(":"));
	let head = part(halves[0]);
	let tail = halves.length == 2 ? part(halves[1]) : [];
	const groups = (list) => {
		const out = [];
		for (const g of list) {
			if (g.includes(".")) {                  // IPv4 at the end
				const v4 = ipv4ToInt(g);
				if (v4 === null) {
					return null;
				}
				out.push(Math.floor(v4 / 65536), v4 % 65536);
			} else {
				if (!/^[0-9a-fA-F]{1,4}$/.test(g)) {
					return null;
				}
				out.push(parseInt(g, 16));
			}
		}
		return out;
	};
	head = groups(head);
	tail = groups(tail);
	if (head === null || tail === null) {
		return null;
	}
	const missing = 8 - head.length - tail.length;
	if ((halves.length == 1 && missing != 0) || missing < 0) {
		return null;
	}
	const all = head.concat(new Array(missing).fill(0), tail);
	let n = 0n;
	for (let i = 0; i < 4; i++) {
		n = (n << 16n) | BigInt(all[i]);
	}
	return n;
}

function keyOf(peer) {
	const host = hostOf(peer.addr || "");
	if (peer.network == "ipv4") {
		return (ipv4ToInt(host) === null) ? null : host;
	}
	if (peer.network == "ipv6") {
		// home connections change their IPv6 address often, the /64 network stays
		const high = ipv6High(host);
		return (high === null) ? null : "6:" + high.toString(16);
	}
	if (peer.network == "onion" || peer.network == "i2p" || peer.network == "cjdns") {
		return "h:" + host;
	}
	return null;                                   // not_publicly_routable and unknown networks
}

function cleanSubver(s) {
	return String(s || "").replace(/[^\x20-\x7e]/g, "").substring(0, SUBVER_MAX);
}


// --- country database ---------------------------------------------------------------------------

function lastIndexAtMost(arr, value) {
	let lo = 0, hi = arr.length - 1, found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (arr[mid] <= value) {
			found = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return found;
}

function countryOf(key) {
	if (!geo) {
		return null;
	}
	let i, code;
	if (key.startsWith("6:")) {
		const high = BigInt("0x" + key.substring(2));
		i = lastIndexAtMost(geo.v6s, high);
		code = (i >= 0 && high <= geo.v6e[i]) ? geo.codes[geo.v6c[i]] : null;
	} else {
		const n = ipv4ToInt(key);
		if (n === null) {
			return null;                           // this node without a public address ("self")
		}
		i = lastIndexAtMost(geo.v4s, n);
		code = (i >= 0 && n <= geo.v4e[i]) ? geo.codes[geo.v4c[i]] : null;
	}
	return (code && /^[A-Z]{2}$/.test(code) && code != "ZZ") ? code : null;
}

async function loadGeo() {
	const v4s = [], v4e = [], v4c = [], v6s = [], v6e = [], v6c = [];
	const codes = [], codeIdx = new Map();
	let bad = 0;

	const lines = readline.createInterface({input: fs.createReadStream(geoFile).pipe(zlib.createGunzip()), crlfDelay: Infinity});
	for await (const line of lines) {
		const f = line.replace(/"/g, "").split(",");
		if (f.length < 3) {
			if (line.trim() !== "") {
				bad++;
			}
			continue;
		}
		const cc = f[2].trim().toUpperCase();
		if (!codeIdx.has(cc)) {
			codeIdx.set(cc, codes.length);
			codes.push(cc);
		}
		const c = codeIdx.get(cc);
		if (f[0].includes(":")) {
			const s = ipv6High(f[0]), e = ipv6High(f[1]);
			if (s === null || e === null) {
				bad++;
				continue;
			}
			v6s.push(s); v6e.push(e); v6c.push(c);
		} else {
			const s = ipv4ToInt(f[0]), e = ipv4ToInt(f[1]);
			if (s === null || e === null) {
				bad++;
				continue;
			}
			v4s.push(s); v4e.push(e); v4c.push(c);
		}
	}

	if (v4s.length == 0) {
		throw new Error("no IPv4 ranges in " + geoFile);
	}
	if (bad > 0) {
		utils.logError("nodesgeobadlines", `${bad} unreadable lines in ${geoFile}, skipped`);
	}
	// the file is sorted by start address; the lookup needs that, so it is made sure
	const sortBy = (s, e, c) => {
		const order = s.map((_, i) => i).sort((a, b) => (s[a] < s[b] ? -1 : (s[a] > s[b] ? 1 : 0)));
		return [order.map(i => s[i]), order.map(i => e[i]), order.map(i => c[i])];
	};
	const [a4s, a4e, a4c] = sortBy(v4s, v4e, v4c);
	const [a6s, a6e, a6c] = sortBy(v6s, v6e, v6c);

	const stat = fs.statSync(geoFile);
	geo = {
		v4s: Uint32Array.from(a4s), v4e: Uint32Array.from(a4e), v4c: Uint16Array.from(a4c),
		v6s: BigUint64Array.from(a6s), v6e: BigUint64Array.from(a6e), v6c: Uint16Array.from(a6c),
		codes: codes,
		date: new Date(stat.mtimeMs).toISOString().substring(0, 10)
	};
	debugLog(`Country database loaded: ${v4s.length} IPv4 and ${v6s.length} IPv6 ranges`);
}

function geoUrl(date) {
	const month = date.toISOString().substring(0, 7);
	return `https://download.db-ip.com/free/dbip-country-lite-${month}.csv.gz`;
}

async function downloadGeo() {
	const now = new Date();
	const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
	let lastError = null;

	// the new month's file comes out during its first days, until then last month's is the newest
	for (const url of [geoUrl(now), geoUrl(previous)]) {
		try {
			const res = await axios.get(url, {responseType: "arraybuffer", timeout: 120000, maxContentLength: GEO_MAX_BYTES, maxRedirects: 3});
			const data = Buffer.from(res.data);
			if (data.length < 2 || data[0] != 0x1f || data[1] != 0x8b) {
				throw new Error("not a gzip file");
			}
			const tmp = geoFile + ".tmp";
			fs.mkdirSync(config.filesystemCacheDir, {recursive: true});
			fs.writeFileSync(tmp, data);
			fs.renameSync(tmp, geoFile);
			debugLog(`Country database downloaded: ${url} (${data.length} bytes)`);
			return;
		} catch (e) {
			lastError = new Error(`${url}: ${e.message}`);
		}
	}
	throw lastError;
}

async function refreshGeo() {
	if (geoLoading) {
		return;
	}
	geoLoading = true;
	try {
		let age = Infinity;
		try {
			age = Date.now() - fs.statSync(geoFile).mtimeMs;
		} catch (e) {
			// no file yet
		}

		if (age > GEO_MAX_AGE_MS && Date.now() - geoLastTry > GEO_RETRY_MS) {
			geoLastTry = Date.now();
			try {
				await downloadGeo();
				geo = null;                         // the new file is loaded below
			} catch (e) {
				// an old file stays in use; without one the nodes count without countries
				utils.logError("nodesgeodownload", `Country database not downloaded, tried again in ${GEO_RETRY_MS / 3600000} hours: ${e.message}`);
			}
		}

		if (!geo && fs.existsSync(geoFile)) {
			try {
				await loadGeo();
				// countries at once, not only at the next refresh
				if (summary) {
					summary = summarize(summary.updated, summary.connected);
				}
			} catch (e) {
				utils.logError("nodesgeoload", `Country database not loaded: ${e.message}`);
			}
		}
	} finally {
		geoLoading = false;
	}
}


// --- seen nodes ---------------------------------------------------------------------------------

function loadSeen() {
	try {
		const data = JSON.parse(fs.readFileSync(seenFile, "utf8"));
		const now = Date.now() / 1000;
		for (const [k, v] of Object.entries(data)) {
			if (v && typeof v.t == "number" && now - v.t < KEEP_SECS) {
				const entry = {t: v.t, n: String(v.n || ""), r: v.r ? 1 : 0, v: cleanSubver(v.v)};
				if (v.s) {
					entry.s = 1;
				}
				seen.set(k, entry);
			}
		}
	} catch (e) {
		if (e.code != "ENOENT") {
			utils.logError("nodesseenload", `${seenFile} not read, the count starts empty: ${e.message}`);
		}
	}
}

function saveSeen() {
	try {
		const tmp = seenFile + ".tmp";
		fs.mkdirSync(config.filesystemCacheDir, {recursive: true});
		fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(seen)));
		fs.renameSync(tmp, seenFile);
	} catch (e) {
		utils.logError("nodesseensave", `${seenFile} not written: ${e.message}`);
	}
}

async function refresh() {
	refreshGeo().catch(e => utils.logError("nodesgeo", e));

	let peers;
	try {
		peers = await rpcApi.getPeerInfo();
	} catch (e) {
		utils.logError("nodespeerinfo", `getpeerinfo failed, the count stays as it was: ${e.message || e}`);
		return;
	}

	const now = Math.floor(Date.now() / 1000);
	const connected = new Set();

	// this node is one of them too: its public address (IPv4 first) gives its country
	try {
		const info = await rpcApi.getNetworkInfo();
		const addresses = (info.localaddresses || []).map(a => String(a.address || ""));
		const own = addresses.find(a => ipv4ToInt(a) !== null)
			|| addresses.find(a => ipv6High(a) !== null)
			|| addresses.find(a => /\.(onion|i2p)$/.test(a));
		let key = "self";
		if (own) {
			key = ipv4ToInt(own) !== null ? own : (ipv6High(own) !== null ? "6:" + ipv6High(own).toString(16) : "h:" + own);
		}
		for (const [k, v] of seen) {
			if (v.s && k != key) {
				seen.delete(k);                    // its address changed, it stays one node
			}
		}
		seen.set(key, {t: now, n: "self", r: (info.connections_in > 0) ? 1 : 0, v: cleanSubver(info.subversion), s: 1});
	} catch (e) {
		utils.logError("nodesnetworkinfo", `getnetworkinfo failed, this node is counted as before: ${e.message || e}`);
	}

	// a customer gets a /48 with many /64 networks: of its nodes that only connected in (never reached by this node)
	// MAX_INBOUND_PER_48 count
	const net48Of = (key) => key.startsWith("6:") ? (BigInt("0x" + key.substring(2)) >> 16n).toString(16) : null;
	const inboundPer48 = new Map();
	let skipped = 0;
	for (const [k, v] of seen) {
		const net = net48Of(k);
		if (net !== null && !v.r && !v.s) {
			inboundPer48.set(net, (inboundPer48.get(net) || 0) + 1);
		}
	}

	for (const peer of (peers || [])) {
		if (!isFullNode(peer)) {
			continue;                              // crawlers and light clients do not serve the chain
		}
		const key = keyOf(peer);
		if (!key) {
			continue;
		}
		connected.add(key);
		const old = seen.get(key);
		const net = net48Of(key);
		if (net !== null && peer.inbound && !old) {
			if ((inboundPer48.get(net) || 0) >= MAX_INBOUND_PER_48) {
				skipped++;
				continue;
			}
			inboundPer48.set(net, (inboundPer48.get(net) || 0) + 1);
		}
		seen.set(key, {
			t: now,
			n: peer.network,
			r: (old && old.r) || !peer.inbound ? 1 : 0,
			v: cleanSubver(peer.subver)
		});
	}
	if (skipped > 0) {
		utils.logError("nodesinboundlimit", `${skipped} connected nodes not counted: their IPv6 /48 has ${MAX_INBOUND_PER_48} counted that only connected in`);
	}

	for (const [k, v] of seen) {
		if (now - v.t >= KEEP_SECS) {
			seen.delete(k);
		}
	}
	if (seen.size > MAX_SEEN) {
		const oldest = [...seen.entries()].sort((a, b) => a[1].t - b[1].t).slice(0, seen.size - MAX_SEEN);
		oldest.forEach(([k]) => seen.delete(k));
		utils.logError("nodesseenlimit", `More than ${MAX_SEEN} nodes in 24 hours, the ${oldest.length} seen longest ago are dropped`);
	}

	saveSeen();
	summary = summarize(now, connected.size);
}

function summarize(now, connected) {
	const countries = new Map();
	const versions = new Map();
	let reachable = 0, hidden = 0, unknown = 0;

	for (const [k, v] of seen) {
		if (v.r) {
			reachable++;
		}
		if (k.startsWith("h:")) {
			hidden++;
		} else {
			const cc = countryOf(k);
			if (cc) {
				countries.set(cc, (countries.get(cc) || 0) + 1);
			} else {
				unknown++;
			}
		}
		const ua = v.v || "?";
		versions.set(ua, (versions.get(ua) || 0) + 1);
	}

	const sorted = (m) => [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
	const versionList = sorted(versions);
	const shown = versionList.slice(0, VERSIONS_SHOWN).map(([v, n]) => ({version: v, nodes: n}));
	const others = versionList.slice(VERSIONS_SHOWN).reduce((sum, [, n]) => sum + n, 0);

	return {
		updated: now,
		hours: KEEP_SECS / 3600,
		nodes: seen.size,
		connected: connected,
		reachable: reachable,
		countries: sorted(countries).map(([cc, n]) => ({country: cc, nodes: n})),
		hidden: hidden,
		unknownCountry: unknown,
		versions: shown,
		otherVersions: others,
		geo: geo ? {source: "DB-IP", url: "https://db-ip.com", license: "CC BY 4.0", date: geo.date} : null
	};
}


function start() {
	if (started || !config.nodeCount) {
		return;
	}
	started = true;
	loadSeen();
	const run = () => refresh().catch(e => utils.logError("nodesrefresh", e));
	run();
	setInterval(run, REFRESH_MS);
}

function getSummary() {
	return summary;
}

module.exports = {
	start: start,
	getSummary: getSummary
};
