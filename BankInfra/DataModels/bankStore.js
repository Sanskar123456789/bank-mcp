const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const ACCOUNT_TYPES = Object.freeze(["Current", "Loan", "Credit Card", "Saving"]);
const OWNERSHIP_TOTAL_BPS = 10_000;

class BankStoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class BankStore {
  #database;

  constructor({
    filename = process.env.BANK_DB_PATH || path.join(__dirname, "..", "..", "bank.sqlite"),
    schemaPath = path.join(__dirname, "schema.sql"),
  } = {}) {
    this.#database = new DatabaseSync(filename);
    this.#database.exec("PRAGMA foreign_keys = ON");
    this.#database.exec(fs.readFileSync(schemaPath, "utf8"));
  }

  createBank({ id, name, currency = "USD" }) {
    this.#database
      .prepare("INSERT INTO banks (id, name, currency) VALUES (?, ?, ?)")
      .run(id, name, currency);
  }

  addUser({ id, bankId, name }) {
    this.#database
      .prepare("INSERT INTO users (id, bank_id, name) VALUES (?, ?, ?)")
      .run(id, bankId, name);
  }

  addCustomer({ id, bankId, name, passwordSalt, passwordHash }) {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.addUser({ id, bankId, name });
      this.#database
        .prepare(
          "INSERT INTO customer_credentials (user_id, password_salt, password_hash) VALUES (?, ?, ?)",
        )
        .run(id, passwordSalt, passwordHash);
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  getCustomerCredentials(userId) {
    return this.#database
      .prepare(
        `SELECT u.id AS user_id, u.bank_id, c.password_salt, c.password_hash
         FROM users AS u
         JOIN customer_credentials AS c ON c.user_id = u.id
         WHERE u.id = ?`,
      )
      .get(userId);
  }

  addCustomerToken({ tokenHash, userId, expiresAt }) {
    this.#database
      .prepare("INSERT INTO customer_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(tokenHash, userId, expiresAt);
  }

  getCustomerByToken(tokenHash, now) {
    return this.#database
      .prepare(
        `SELECT u.id AS user_id, u.bank_id
         FROM customer_tokens AS t
         JOIN users AS u ON u.id = t.user_id
         WHERE t.token_hash = ? AND t.expires_at > ?`,
      )
      .get(tokenHash, now);
  }

  removeCustomerToken(tokenHash) {
    this.#database.prepare("DELETE FROM customer_tokens WHERE token_hash = ?").run(tokenHash);
  }

  createAccount({ id, bankId, type, balanceMinor = 0, owners }) {
    if (!ACCOUNT_TYPES.includes(type)) {
      throw new TypeError(`Account type must be one of: ${ACCOUNT_TYPES.join(", ")}`);
    }
    if (!Array.isArray(owners) || owners.length === 0) {
      throw new TypeError("An account must have at least one owner");
    }
    const ownerIds = new Set();
    const shareTotal = owners.reduce((total, owner) => {
      if (!owner.userId || ownerIds.has(owner.userId)) {
        throw new TypeError("Account owners must have unique, non-empty user ids");
      }
      if (!Number.isInteger(owner.shareBps) || owner.shareBps <= 0) {
        throw new TypeError("Each owner shareBps must be a positive integer");
      }
      ownerIds.add(owner.userId);
      return total + owner.shareBps;
    }, 0);
    if (shareTotal !== OWNERSHIP_TOTAL_BPS) {
      throw new TypeError(`Account ownership shares must total ${OWNERSHIP_TOTAL_BPS} basis points`);
    }

    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#database
        .prepare("INSERT INTO accounts (id, bank_id, type, balance_minor) VALUES (?, ?, ?, ?)")
        .run(id, bankId, type, balanceMinor);
      const addOwner = this.#database.prepare(
        "INSERT INTO account_owners (bank_id, account_id, user_id, share_bps) VALUES (?, ?, ?, ?)",
      );
      for (const owner of owners) {
        addOwner.run(bankId, id, owner.userId, owner.shareBps);
      }
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  addBankAsset({ id, bankId, type, balanceMinor }) {
    this.#database
      .prepare("INSERT INTO bank_assets (id, bank_id, type, balance_minor) VALUES (?, ?, ?, ?)")
      .run(id, bankId, type, balanceMinor);
  }

  transferFunds({ fromAccountId, toAccountId, userId, amountMinor, idempotencyKey }) {
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      throw new BankStoreError(400, "amountMinor must be a positive integer in minor currency units");
    }
    if (
      typeof idempotencyKey !== "string" ||
      idempotencyKey.trim().length === 0 ||
      idempotencyKey.length > 128
    ) {
      throw new BankStoreError(400, "idempotencyKey must be between 1 and 128 characters");
    }
    if (fromAccountId === toAccountId) {
      throw new BankStoreError(400, "Source and destination accounts must be different");
    }

    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const previousTransfer = this.#database
        .prepare(
          `SELECT t.id, t.bank_id, t.from_account_id, t.to_account_id,
                  t.amount_minor, t.created_at, b.currency
           FROM transfers AS t
           JOIN banks AS b ON b.id = t.bank_id
           WHERE t.initiated_by_user_id = ? AND t.idempotency_key = ?`,
        )
        .get(userId, idempotencyKey);
      if (previousTransfer) {
        if (
          previousTransfer.from_account_id !== fromAccountId ||
          previousTransfer.to_account_id !== toAccountId ||
          previousTransfer.amount_minor !== amountMinor
        ) {
          throw new BankStoreError(409, "idempotencyKey was already used for a different transfer");
        }
        this.#database.exec("COMMIT");
        return {
          transferId: previousTransfer.id,
          bankId: previousTransfer.bank_id,
          currency: previousTransfer.currency,
          fromAccountId,
          toAccountId,
          amountMinor,
          createdAt: previousTransfer.created_at,
          replayed: true,
        };
      }

      const source = this.#database
        .prepare(
          `SELECT a.id, a.bank_id, a.type, b.currency, ub.balance_minor AS available_minor,
                  (SELECT COUNT(*) FROM account_owners AS o WHERE o.account_id = a.id) AS owner_count
           FROM accounts AS a
           JOIN banks AS b ON b.id = a.bank_id
           LEFT JOIN user_account_balances AS ub
             ON ub.account_id = a.id AND ub.bank_id = a.bank_id AND ub.user_id = ?
           WHERE a.id = ?`,
        )
        .get(userId, fromAccountId);
      if (!source) {
        throw new BankStoreError(404, "Source account does not exist");
      }
      if (source.available_minor === null) {
        throw new BankStoreError(403, "Customer does not own the source account");
      }
      if (source.owner_count !== 1) {
        throw new BankStoreError(403, "Transfers require a solely owned source account");
      }

      const destination = this.#database
        .prepare("SELECT id, bank_id, type FROM accounts WHERE id = ?")
        .get(toAccountId);
      if (!destination) {
        throw new BankStoreError(404, "Destination account does not exist");
      }
      if (destination.bank_id !== source.bank_id) {
        throw new BankStoreError(400, "Transfers must be between accounts at the same bank");
      }
      if (!["Current", "Saving"].includes(source.type) || !["Current", "Saving"].includes(destination.type)) {
        throw new BankStoreError(400, "Transfers are only allowed between Current and Saving accounts");
      }
      if (amountMinor > source.available_minor) {
        throw new BankStoreError(409, "Insufficient available balance");
      }

      const debit = this.#database
        .prepare("UPDATE accounts SET balance_minor = balance_minor - ? WHERE id = ?")
        .run(amountMinor, fromAccountId);
      const credit = this.#database
        .prepare("UPDATE accounts SET balance_minor = balance_minor + ? WHERE id = ?")
        .run(amountMinor, toAccountId);
      if (debit.changes !== 1 || credit.changes !== 1) {
        throw new BankStoreError(409, "Transfer could not be completed");
      }

      const id = crypto.randomUUID();
      const createdAt = Math.floor(Date.now() / 1000);
      this.#database
        .prepare(
          `INSERT INTO transfers
             (id, bank_id, from_account_id, to_account_id, initiated_by_user_id,
              idempotency_key, amount_minor, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, source.bank_id, fromAccountId, toAccountId, userId, idempotencyKey, amountMinor, createdAt);
      this.#database.exec("COMMIT");

      return {
        transferId: id,
        bankId: source.bank_id,
        currency: source.currency,
        fromAccountId,
        toAccountId,
        amountMinor,
        createdAt,
        replayed: false,
      };
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  getBankAssetSummary(bankId) {
    const bank = this.#database.prepare("SELECT currency FROM banks WHERE id = ?").get(bankId);
    if (!bank) {
      throw new TypeError(`Bank ${bankId} does not exist`);
    }

    const totalsByType = {
      Cash: 0,
      Securities: 0,
      Other: 0,
      LoanReceivables: 0,
      CreditCardReceivables: 0,
    };
    const rows = this.#database
      .prepare("SELECT asset_type, total_assets_minor FROM bank_asset_totals WHERE bank_id = ?")
      .all(bankId);
    for (const row of rows) {
      totalsByType[row.asset_type] = row.total_assets_minor;
    }

    return {
      bankId,
      currency: bank.currency,
      totalsByType,
      totalAssetsMinor: Object.values(totalsByType).reduce((total, amount) => total + amount, 0),
    };
  }

  getUserPosition(userId) {
    const position = this.#database
      .prepare(
        `SELECT user_id, bank_id, currency, deposit_assets_minor,
                loan_liabilities_minor, credit_card_liabilities_minor,
                net_position_minor
         FROM customer_positions
         WHERE user_id = ?`,
      )
      .get(userId);
    if (!position) {
      throw new TypeError(`User ${userId} does not exist`);
    }

    const accounts = this.#database
      .prepare(
        `SELECT account_id, type, share_bps, balance_minor
         FROM user_account_balances
         WHERE user_id = ?
         ORDER BY account_id`,
      )
      .all(userId);

    return {
      userId: position.user_id,
      bankId: position.bank_id,
      currency: position.currency,
      depositAssetsMinor: position.deposit_assets_minor,
      loanLiabilitiesMinor: position.loan_liabilities_minor,
      creditCardLiabilitiesMinor: position.credit_card_liabilities_minor,
      netPositionMinor: position.net_position_minor,
      accounts: accounts.map((account) => ({
        accountId: account.account_id,
        type: account.type,
        shareBps: account.share_bps,
        balanceMinor: account.balance_minor,
      })),
    };
  }

  close() {
    this.#database.close();
  }
}

module.exports = { ACCOUNT_TYPES, BankStore };
