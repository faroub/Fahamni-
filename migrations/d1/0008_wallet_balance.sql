CREATE TABLE IF NOT EXISTS wallet_balances (
  profile_uid TEXT PRIMARY KEY,
  balance_dzd INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO wallet_balances (profile_uid, balance_dzd, updated_at)
SELECT profile_uid, COALESCE(SUM(delta_dzd), 0), datetime('now')
FROM wallet_ledger_entries
GROUP BY profile_uid
ON CONFLICT(profile_uid) DO UPDATE SET balance_dzd = excluded.balance_dzd, updated_at = excluded.updated_at;
