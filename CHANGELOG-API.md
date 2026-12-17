This changelog tracks changes to the public API available at `/api`. It is kept separate from the app changelog, so the API can follow semantic versioning on its own.

##### v1.2.1
###### 2026-12-17

* Miner summary: at most 30 days, one summary per visitor at a time and a few in all, otherwise `{"success":false,"error":"Busy, please try again shortly."}`
* Transaction: inputs past the first 50 count toward the cost limit of the wallet calls; when it is used up only the first inputs carry their address and value

##### v1.2.0
###### 2026-12-09

* Nodes `/api/nodes`: full nodes seen in the last 24 hours, how many accept connections, per country and per version, no addresses

##### v1.1.2
###### 2026-12-07

* Block and block header: a height above the tip, an unknown hash or no number answer `{"success":false,"error":"Block not found"}`
* Wallet history: `?after=<height>` gives only transactions of later blocks and unconfirmed ones, only shown transactions are read
* Wallet balances: `tip` with the height of the chain

##### v1.1.1
###### 2026-11-28

* Xpub txid search: `gapLimit` at most 20, each address checked counts toward the cost limit of the wallet calls (429 with Retry-After)
* Address answers can be up to 10 s old, like the wallet calls
* Wallet balances: each unconfirmed transaction read for `incoming` counts toward the cost limit
* Wallet history: each transaction read from the node counts toward the cost limit, transactions with up to 100 inputs and outputs are cached (5 before), so a history asked again costs little
* Wallet history and tip check: no memo for mined (coinbase) transactions, their OP_RETURN is the witness commitment
* Wallet calls subscribe their address at the Electrum server: an address asked again is answered at once, also one with thousands of transactions

##### v1.1.0
###### 2026-11-21

* Tip check for hubs `/api/wallet/tip/<address>/<txid>`: confirmations, amount paid to the address, block time and memo of one transaction as one plain text line, also for the Verlihub user agent; a payment of the address itself pays it 0

##### v1.0.1
###### 2026-11-09

* Wallet calls have their own limit by cost per visitor (answer 429 with Retry-After), balance and history answers can be up to 10 s old
* Sending answers 400 only when the node refused the transaction, 503 when the outcome is unknown (the transaction may have been sent)

##### v1.0.0
###### 2026-11-08

* Forked from [btc-rpc-explorer](https://github.com/janoside/btc-rpc-explorer) v3.5.1 (API v2.0.0)
* Wallet calls for FearDC under `/api/wallet/`: unspent outputs, balances of several addresses, sending a transaction
