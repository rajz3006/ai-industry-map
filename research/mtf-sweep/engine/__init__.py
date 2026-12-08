"""MTF Sweep V1.5 backtest engine (research only).

Modules (see ENGINE_CONTRACT.md):
  params    - one frozen dataclass `Params` with every V1.5 threshold and lead default
  data      - store loaders (m5, daily, ref tables) + dividend back-adjust
  daily_ctx - per symbol per session D: daily context known before D's open
  intraday  - per-bar features, basket breadth, R-01 guard, per-session open/gap/ORL
  gates     - M-01 / M-02 / M-03 per session, C-01 per symbol-session
"""
from .params import Params, BUCKETS, UNIVERSE, BENCHMARKS, bucket_of  # noqa: F401
