# Installing the FDCX Explorer

A web block explorer for **FearDC (FDCX)**. It reads everything from a local `fdcxd` node over RPC —
no database of its own — so setup is: run a node, point the explorer at it, open a browser.

> Forked from [btc-rpc-explorer](https://github.com/janoside/btc-rpc-explorer) (MIT). FDCX is a Bitcoin
> Core fork, so the block/transaction machinery is unchanged; the fork adds the FDCX coin definition and
> trims Bitcoin-specific integrations. FDCX's ASIC-resistant PoW (FDCXHash) is validated by the node —
> the explorer only displays what `fdcxd` returns, so no hashing changes are needed.

## 1. Requirements

- A synced **`fdcxd`** node with **`txindex=1`** and RPC enabled (see below).
- **Node.js 18+** (20 LTS recommended) and **npm**.

## 2. Node (`fdcxd`) configuration

In your `fdcx.conf`:

```ini
server=1
txindex=1                 # required: the explorer looks up transactions by id
rpcworkqueue=32           # >= the explorer's BTCEXP_RPC_CONCURRENCY (default 10)

# Authenticate with EITHER a user/password pair OR the auto-generated cookie file.
rpcuser=REPLACE_WITH_RPC_USER
rpcpassword=REPLACE_WITH_A_STRONG_RPC_PASSWORD
```

Enabling `txindex` on an existing node triggers a one-time reindex. Restart `fdcxd` after editing the
config and let it finish syncing before the explorer will show a full chain.

Default RPC ports: **mainnet `3328`**, **testnet `13328`**.

## 3. Install

```bash
git clone https://github.com/fdcx-chain/fdcx-explorer.git
cd fdcx-explorer
npm install
```

## 4. Configure

Copy the sample environment file and edit it:

```bash
cp .env-sample .env
```

Minimum settings for a local node:

| Variable | Value | Notes |
|---|---|---|
| `BTCEXP_COIN` | `FDCX` | selects the FDCX coin definition (default) |
| `BTCEXP_BITCOIND_HOST` | `127.0.0.1` | the node's RPC host |
| `BTCEXP_BITCOIND_PORT` | `3328` (main) / `13328` (test) | node RPC port |
| `BTCEXP_BITCOIND_USER` | `REPLACE_WITH_RPC_USER` | omit if using the cookie |
| `BTCEXP_BITCOIND_PASS` | `REPLACE_WITH_RPC_PASSWORD` | omit if using the cookie |
| `BTCEXP_BITCOIND_COOKIE` | `/path/to/.cookie` | alternative to user/pass |
| `BTCEXP_HOST` | `127.0.0.1` | address the explorer binds to |
| `BTCEXP_PORT` | `3002` | port the explorer serves on |
| `BTCEXP_NO_RATES` | `true` | disables fiat/price lookups (FDCX has no price feed yet) |
| `BTCEXP_PRIVACY_MODE` | `true` | optional: blocks all outbound third-party requests |

## 5. Run

```bash
npm start
```

Open `http://127.0.0.1:3002`. You should see the FDCX chain tip, recent blocks, and working
block/transaction/search pages.

## 6. Optional: address balances & history

Out of the box the explorer serves blocks, transactions, and search from the node. Full **address**
balance/history needs an external address index: [fdcx-electrs](https://github.com/fdcx-chain/fdcx-electrs)
on the same machine. Set `BTCEXP_ADDRESS_API=electrum` and
`BTCEXP_ELECTRUM_SERVERS=tcp://127.0.0.1:3332` (testnet `13332`). The wallet calls of the API that the
FearDC client uses (balance, coins, sending, tip checks) need it too. Leave `BTCEXP_ADDRESS_API` unset to
run without address pages and without the wallet calls.

## 7. Running as a service

For anything beyond local use, run the explorer under a process manager (systemd, pm2, …) and serve it
through a TLS-terminating reverse proxy rather than exposing the app port directly. If you host it under
a sub-path, set `BTCEXP_BASEURL` (e.g. `/explorer/`). Keep the node's RPC bound to localhost.

## Notes

- **Prices/fiat are intentionally off** — FDCX is not listed, so the exchange-rate plumbing is present
  but inert; re-enable it later by wiring a real feed and unsetting `BTCEXP_NO_RATES`.
- The explorer needs only **read** access to the node. It never needs the wallet and places no orders.
- See `.env-sample` for the full list of tuning options (caching, Redis, slow-device mode, SSO, etc.).
