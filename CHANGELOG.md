##### v1.3.3
###### 2026-12-18

* OP_RETURN data shows as text only when all of it is text, other data shows as hex, not as broken characters
* Fixed: confirmations of a transaction or block and the link to the next block stayed as first read for up to 15 minutes, now counted from the current tip

##### v1.3.2
###### 2026-12-17

* Block and mempool transaction pages keep the page size of the site
* Miner summary API counts with the summary builds of the pages, the last 30 days of blocks stay in memory
* Transactions with many inputs or outputs and the xpub page count their node calls toward the limit per visitor
* UTXO set is counted once while more requests wait for it
* Node count: at most 4 networks of one IPv6 /48 that only connect in
* Old projected blocks page removed

##### v1.3.1
###### 2026-12-11

* Signed messages use FDCX's own prefix, like FearDC Core 32.1.1
* Transaction page no longer fails when the transaction is mined while the page loads

##### v1.3.0
###### 2026-12-09

* Node count: the node and its peers of the last 24 hours per country, for feardc.net, through `/api/nodes`

##### v1.2.1
###### 2026-12-07

* Block that does not exist shows "not found" instead of an error
* Mistyped address shows "not found" without errors
* Pages, blocks, transactions and addresses that are not found count as NotFound in admin, not as errors
* Block that does not exist asked for through the API counts as not found, not as an error
* FearDC payment message: the payer tag shows as hex and the message as text, not as broken characters
* Wallet history reads only the transactions it shows, a mining wallet no longer runs into the limit per visitor

##### v1.2.0
###### 2026-11-23

* Mainnet genesis with its OP_RETURN headline, each network shows its own genesis
* Genesis transaction page works when the chain has only genesis
* Block analysis examples are blocks of this chain
* Difficulty follows the per-block retarget: change over the last 288 blocks, history chart by block, no 20,160-block periods
* Hashrate of the last hour on the home page, 1 and 7 days next to it

##### v1.1.0
###### 2026-11-21

* Tip check for hubs in the wallet API, Verlihub announces tips to its address with it
* Electrum server that starts after the explorer or does not answer yet is connected as soon as it is up, wallet API was offline until a restart

##### v1.0.1
###### 2026-11-09

* Wallet API: own limit per visitor, short cache, time limit on Electrum
* Latest Transfers: sent and failed sends apart, repeated sends counted
* Client address only from a proxy on this machine (`BTCEXP_TRUST_PROXY`)

##### v1.0.0
###### 2026-11-08

* Forked from [btc-rpc-explorer](https://github.com/janoside/btc-rpc-explorer) v3.5.1
