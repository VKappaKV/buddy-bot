CREATE TABLE ai_routes (
  use_case TEXT PRIMARY KEY NOT NULL CHECK (use_case IN ('diary-intent', 'daily-summary')),
  model TEXT NOT NULL,
  fallback_model TEXT,
  strategy TEXT NOT NULL CHECK (strategy IN ('balanced', 'price', 'latency', 'throughput'))
);
