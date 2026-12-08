#!/bin/bash
# Usage: run.sh <script.ts>   (loads Alpaca keys from .env.local without printing them)
cd /Users/Rajz/Documents/My_Codebase/ai-industry-map || exit 1
set -a; . ./.env.local; set +a
exec node --disable-warning=ExperimentalWarning --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "research/trading-backtests/sweep-rotation/$1"
