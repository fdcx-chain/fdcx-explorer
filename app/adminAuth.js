"use strict";

const crypto = require("crypto");
const basicAuth = require("basic-auth");

// Pages for the explorer's operator (server internals, peer IP addresses). Closed by default (404).
// They open with their own login when BTCEXP_ADMIN_PASSWORD is set (the rest of the site stays
// public), or for a private explorer (BTCEXP_BASIC_AUTH_PASSWORD, req.authenticated).
module.exports = function adminOnly(req, res, next) {
	if (req.authenticated) {
		return next();
	}

	const adminPassword = process.env.BTCEXP_ADMIN_PASSWORD;
	if (!adminPassword) {
		res.status(404).send("Not found.");

		return;
	}

	// compare hashes in constant time, so the answer time tells nothing about the password
	const cred = basicAuth(req);
	const given = crypto.createHash("sha256").update(cred ? cred.pass : "").digest();
	const wanted = crypto.createHash("sha256").update(adminPassword).digest();

	if (cred && crypto.timingSafeEqual(given, wanted)) {
		// the login is sent only to the pages that asked for it, so the session remembers it for the menu links;
		// it opens nothing, every admin page checks the password again
		if (req.session) {
			req.session.isAdmin = true;
		}

		res.locals.adminMenuLink = true;

		return next();
	}

	res.set("WWW-Authenticate", `Basic realm="Explorer admin"`).sendStatus(401);
};
