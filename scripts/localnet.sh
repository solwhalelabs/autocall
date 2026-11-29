#!/usr/bin/env bash
# Local Solana validator with the real pm-AMM program (and Metaplex metadata) cloned from devnet.
# Use it when devnet SOL is unavailable: everything (markets, trades, resolution) runs locally.
set -euo pipefail
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
cd "$(dirname "$0")/.."
mkdir -p localnet
exec solana-test-validator --reset --ledger localnet/ledger \
  --url https://api.devnet.solana.com \
  --clone-upgradeable-program GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y \
  --clone-upgradeable-program metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s \
  --quiet
