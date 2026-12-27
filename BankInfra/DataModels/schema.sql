PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS banks (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  bank_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  UNIQUE (id, bank_id),
  FOREIGN KEY (bank_id) REFERENCES banks (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_credentials (
  user_id TEXT PRIMARY KEY NOT NULL,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS customer_tokens_user_id ON customer_tokens (user_id);

CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY NOT NULL,
  bank_id TEXT NOT NULL,
  from_account_id TEXT NOT NULL,
  to_account_id TEXT NOT NULL,
  initiated_by_user_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
  amount_minor INTEGER NOT NULL
    CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  created_at INTEGER NOT NULL,
  CHECK (from_account_id != to_account_id),
  UNIQUE (initiated_by_user_id, idempotency_key),
  FOREIGN KEY (from_account_id, bank_id) REFERENCES accounts (id, bank_id),
  FOREIGN KEY (to_account_id, bank_id) REFERENCES accounts (id, bank_id),
  FOREIGN KEY (initiated_by_user_id, bank_id) REFERENCES users (id, bank_id)
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  bank_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('Current', 'Loan', 'Credit Card', 'Saving')),
  balance_minor INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(balance_minor) = 'integer' AND balance_minor >= 0),
  UNIQUE (id, bank_id),
  FOREIGN KEY (bank_id) REFERENCES banks (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS account_owners (
  bank_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  share_bps INTEGER NOT NULL CHECK (share_bps BETWEEN 1 AND 10000),
  PRIMARY KEY (account_id, user_id),
  FOREIGN KEY (account_id, bank_id) REFERENCES accounts (id, bank_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, bank_id) REFERENCES users (id, bank_id) ON DELETE CASCADE
);

CREATE TRIGGER IF NOT EXISTS account_owner_shares_insert
BEFORE INSERT ON account_owners
WHEN COALESCE(
  (SELECT SUM(share_bps) FROM account_owners WHERE account_id = NEW.account_id),
  0
) + NEW.share_bps > 10000
BEGIN
  SELECT RAISE(ABORT, 'account ownership shares cannot exceed 10000 basis points');
END;

CREATE TRIGGER IF NOT EXISTS account_owner_shares_update
BEFORE UPDATE OF share_bps, account_id ON account_owners
WHEN COALESCE(
  (
    SELECT SUM(share_bps)
    FROM account_owners
    WHERE account_id = NEW.account_id AND user_id != OLD.user_id
  ),
  0
) + NEW.share_bps > 10000
BEGIN
  SELECT RAISE(ABORT, 'account ownership shares cannot exceed 10000 basis points');
END;

CREATE TABLE IF NOT EXISTS bank_assets (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(id)) > 0),
  bank_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('Cash', 'Securities', 'Other')),
  balance_minor INTEGER NOT NULL CHECK (typeof(balance_minor) = 'integer' AND balance_minor >= 0),
  FOREIGN KEY (bank_id) REFERENCES banks (id) ON DELETE CASCADE
);

CREATE VIEW IF NOT EXISTS bank_asset_totals AS
SELECT bank_id, type AS asset_type, SUM(balance_minor) AS total_assets_minor
FROM bank_assets
GROUP BY bank_id, type
UNION ALL
SELECT bank_id,
       CASE type
         WHEN 'Loan' THEN 'LoanReceivables'
         WHEN 'Credit Card' THEN 'CreditCardReceivables'
       END AS asset_type,
       SUM(balance_minor) AS total_assets_minor
FROM accounts
WHERE type IN ('Loan', 'Credit Card')
GROUP BY bank_id, type;

CREATE VIEW IF NOT EXISTS user_account_balances AS
WITH owner_shares AS (
  SELECT a.id AS account_id,
         a.bank_id,
         a.type,
         a.balance_minor,
         o.user_id,
         o.share_bps,
         (a.balance_minor / 10000) * o.share_bps
           + ((a.balance_minor % 10000) * o.share_bps) / 10000 AS base_minor,
         ((a.balance_minor % 10000) * o.share_bps) % 10000 AS remainder
  FROM accounts AS a
  JOIN account_owners AS o
    ON o.account_id = a.id AND o.bank_id = a.bank_id
),
ranked_shares AS (
  SELECT *,
         ROW_NUMBER() OVER (
           PARTITION BY account_id
           ORDER BY remainder DESC, user_id ASC
         ) AS remainder_rank,
         balance_minor - SUM(base_minor) OVER (PARTITION BY account_id) AS unallocated_minor
  FROM owner_shares
)
SELECT account_id,
       bank_id,
       type,
       user_id,
       share_bps,
       base_minor + CASE WHEN remainder_rank <= unallocated_minor THEN 1 ELSE 0 END
         AS balance_minor
FROM ranked_shares;

CREATE VIEW IF NOT EXISTS customer_positions AS
SELECT u.id AS user_id,
       u.bank_id,
       b.currency,
       COALESCE(SUM(
         CASE WHEN a.type IN ('Current', 'Saving') THEN a.balance_minor ELSE 0 END
       ), 0) AS deposit_assets_minor,
       COALESCE(SUM(CASE WHEN a.type = 'Loan' THEN a.balance_minor ELSE 0 END), 0)
         AS loan_liabilities_minor,
       COALESCE(SUM(CASE WHEN a.type = 'Credit Card' THEN a.balance_minor ELSE 0 END), 0)
         AS credit_card_liabilities_minor,
       COALESCE(SUM(
         CASE
           WHEN a.type IN ('Current', 'Saving') THEN a.balance_minor
           ELSE -a.balance_minor
         END
       ), 0) AS net_position_minor
FROM users AS u
JOIN banks AS b ON b.id = u.bank_id
LEFT JOIN user_account_balances AS a ON a.user_id = u.id AND a.bank_id = u.bank_id
GROUP BY u.id, u.bank_id, b.currency;
