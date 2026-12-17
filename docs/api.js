// Example links ("testUrl") may use $GENESIS_HASH and $GENESIS_TXID: the API docs page fills in the
// values of the chain the explorer runs on. Entries with a placeholder in "url" and no "testUrl" are
// shown without a link.
module.exports = {
	"version": "1.2.1",
	"baseUrl": "/api",

	"routes":[
		// blocks
		{
			"category":"blocks",
			"url":"/block/$HASH",
			"desc":"Returns the details of the block with the given hash.",
			"testUrl":"/block/$GENESIS_HASH"
		},

		{
			"category":"blocks",
			"url":"/block/$HEIGHT",
			"desc":"Returns the details of the block at the given height.",
			"testUrl":"/block/0"
		},

		{
			"category":"blocks",
			"url":"/block/header/$HASH",
			"desc":"Returns the details of the block header with the given hash.",
			"testUrl":"/block/header/$GENESIS_HASH"
		},

		{
			"category":"blocks",
			"url":"/block/header/$HEIGHT",
			"desc":"Returns the details of the block header at the given height.",
			"testUrl":"/block/header/0"
		},

		{
			"category":"blocks",
			"url":"/blocks/tip",
			"desc":"Returns basic details about the chain tip."
		},




		// transactions
		{
			"category":"transactions",
			"url":"/tx/$TXID",
			"desc":"Returns the details of the transaction with the given txid. Inputs past the first 50 count toward a limit per visitor, shared with the FearDC wallet calls; when it is used up only the first inputs carry their address and value.",
			"testUrl": "/tx/$GENESIS_TXID"
		},
		{
			"category":"transactions",
			"url":"/tx/volume/24h",
			"desc":"Returns total output of all transactions over the last 24hrs.",
			"testUrl": "/tx/volume/24h",
			"hideInSlowMode": true
		},




		// blockchain
		{
			"category":"blockchain",
			"url":"/blockchain/coins",
			"desc":"Returns the current coin supply: from the node's UTXO set snapshot once it is loaded, calculated from the emission schedule before that (type 'estimated')."
		},
		{
			"category":"blockchain",
			"url":"/blockchain/utxo-set",
			"desc":"Returns the latest UTXO Set snapshot. Warning: This call can be very slow, depending on node hardware and index configurations."
		},
		{
			"category":"blockchain",
			"url":"/blockchain/next-halving",
			"desc":"Returns details about the emission end: FDCX has no halvings, so this is the first block without a subsidy, with an estimated date."
		},





		// addresses
		{
			"category":"addresses",
			"url":"/address/$ADDRESS",
			"desc":"Returns a summary of data pertaining to the given address. Transactions of the address are only returned when an Address API (Electrum protocol server, see .env-sample) is configured; the optional parameters below apply to those transactions.",
			"optionalParams": {
				"limit":"Number of transactions to return (at most 50)",
				"offset":"Offset into transactions",
				"sort":"Sorting direction for transactions ('desc'=new first, 'asc'=old first)"
			}
		},





		// xyz-pubs
		{
			"category":"xpubs",
			"url":"/xyzpub/$XPUB",
			"desc":"Returns details for the specified extended public key, including related keys and addresses.",
			"optionalParams": {
				"limit":"The number of addresses to return (at most 100)",
				"offset":"Offset into the list of addresses"
			},
			"testUrl": "/xyzpub/xpub6EuV33a2DXxAhoJTRTnr8qnysu81AA4YHpLY6o8NiGkEJ8KADJ35T64eJsStWsmRf1xXkEANVjXFXnaUKbRtFwuSPCLfDdZwYNZToh4LBCd"
		},
		{
			"category":"xpubs",
			"url":"/xyzpub/addresses/$XPUB",
			"desc":"Returns a list of addresses derived from the given [xyz]pub.",
			"optionalParams": {
				"receiveOrChange":"0 for 'receive' addresses (default); 1 for 'change' addresses",
				"limit":"Number of addresses to return (at most 100)",
				"offset":"Offset into addresses"
			},
			"testUrl":"/xyzpub/addresses/xpub6EuV33a2DXxAhoJTRTnr8qnysu81AA4YHpLY6o8NiGkEJ8KADJ35T64eJsStWsmRf1xXkEANVjXFXnaUKbRtFwuSPCLfDdZwYNZToh4LBCd"
		},
		{
			"category":"xpubs",
			"url":"/xyzpub/txids/$XPUB",
			"desc":"Returns a list of transaction IDs associated with the given [xyz]pub. Needs an Address API (Electrum protocol server, see .env-sample). Each address checked counts toward a limit per visitor, shared with the FearDC wallet calls (429 when it is used up).",
			"optionalParams": {
				"gapLimit":"Number of unused addresses in a row that ends the search (default and at most 20)",
				"limit":"Forced limit on the number of addresses to search through, both 'receive' and 'change' (at most 1000)"
			},
			"testUrl":"/xyzpub/txids/xpub6EuV33a2DXxAhoJTRTnr8qnysu81AA4YHpLY6o8NiGkEJ8KADJ35T64eJsStWsmRf1xXkEANVjXFXnaUKbRtFwuSPCLfDdZwYNZToh4LBCd"
		},




		// mining
		{
			"category":"mining",
			"url":"/mining/hashrate",
			"desc":"Returns the network hash rate, estimated over the last 1, 7, 30, 90, and 365 days."
		},
		{
			"category":"mining",
			"url":"/mining/diff-adj-estimate",
			"desc":"Returns the change of the difficulty over the last 288 blocks (one ASERT half-life, 4.8 hours) as a percentage. FDCX adjusts the difficulty on every block."
		},
		{
			"category":"mining",
			"url":"/mining/next-block",
			"desc":"Returns a summary for the estimated next block to be mined (produced via getblocktemplate)."
		},
		{
			"category":"mining",
			"url":"/mining/next-block/txids",
			"desc":"Returns a list of the transaction IDs included in the estimated next block to be mined (produced via getblocktemplate)."
		},
		{
			"category":"mining",
			"url":"/mining/next-block/includes/$TXID",
			"desc":"Returns whether the specified transaction ID is included in the estimated next block to be mined (produced via getblocktemplate)."
		},
		{
			"category":"mining",
			"url":"/mining/miner-summary",
			"desc":"Returns which miners mined the blocks of the given period (at most 30 days), with their block counts, subsidies and fees. One summary per visitor at a time and a few in all: otherwise the answer is 'Busy, please try again shortly.'",
			"optionalParams": {
				"since":"Use the form 'Nd' to specify the number of day to look back (e.g. 'since=7d' will analyze the last 7 days)",
				"startHeight+endHeight":"Use these 2 parameters to specify a custom start/end height (e.g. 'startHeight=0&endHeight=24' to analyze the first 25 blocks)"
			},
			"testUrl":"/mining/miner-summary?since=1d"
		},





		// mempool
		{
			"category":"mempool",
			"url":"/mempool/count",
			"desc":"Returns the number of transactions in the node's mempool."
		},
		{
			"category":"mempool",
			"url":"/mempool/summary",
			"desc":"Returns a summary of the node's mempool (full output from 'getmempoolinfo')",
			"example": {"loaded":true,"size":225,"bytes":76209,"usage":410496,"total_fee":0.01763495,"maxmempool":15000000,"mempoolminfee":0.00001,"minrelaytxfee":0.00001,"unbroadcastcount":0}
		},
		{
			"category":"mempool",
			"url":"/mempool/fees",
			"desc":"Returns recommended fee rates in fearcent/vB for the next block, ~30 min, ~1 hr, and ~1 day (at most 1008 blocks, the node's estimate limit).",
			"example": {"nextBlock":17,"30min":9,"60min":9,"1day":9}
		},



		// network
		{
			"category":"network",
			"url":"/nodes",
			"desc":"Returns this explorer's node and the full nodes it was connected to in the last 24 hours: how many, how many accept connections, per country (IP geolocation by DB-IP) and per version. Counted every 5 minutes, addresses are never shown."
		},



		// price
		{
			"category":"price",
			"url":"/price",
			"desc":"Returns the price of 1 FDCX, in USD, EUR, GBP, and XAU. Not available yet: FDCX has no price feed.",
			"optionalParams": {
				"format":"Set to 'true' to include thousands-separator formatting in results"
			}
		},
		{
			"category":"price",
			"url":"/price/marketcap",
			"desc":"Returns the market cap, in USD, EUR, GBP, XAU. Not available yet: FDCX has no price feed.",
		},
		{
			"category":"price",
			"url":"/price/sats",
			"desc":"Returns the price of 1 unit of [USD, EUR, GBP, XAU] (e.g. 1 \"usd\") in fearcents. Not available yet: FDCX has no price feed.",
		},




		// admin
		{
			"category":"admin",
			"url":"/version",
			"desc":"Returns the semantic version of the public API, which is maintained separate from the app version."
		},

	]
}
