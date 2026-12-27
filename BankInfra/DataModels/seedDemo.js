const crypto = require("node:crypto");
const { derivePasswordHash } = require("../Security/passwords");
const { BankStore } = require("./bankStore");

async function seedDemo() {
  const password = process.env.DEMO_CUSTOMER_PASSWORD;
  if (typeof password !== "string" || password.length < 12 || password.length > 1024) {
    throw new TypeError("Set DEMO_CUSTOMER_PASSWORD to a value between 12 and 1024 characters");
  }

  const store = new BankStore({
    filename: process.env.BANK_DB_PATH || undefined,
  });
  try {
    const bankId = "bank-demo";
    const customerId = "customer-demo";
    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = (await derivePasswordHash(password, salt)).toString("hex");

    store.createBank({ id: bankId, name: "Demo Bank", currency: "USD" });
    store.addCustomer({
      id: customerId,
      bankId,
      name: "Demo Customer",
      passwordSalt: salt,
      passwordHash,
    });
    store.addUser({ id: "customer-recipient", bankId, name: "Demo Recipient" });
    store.createAccount({
      id: "demo-current",
      bankId,
      type: "Current",
      balanceMinor: 100000,
      owners: [{ userId: customerId, shareBps: 10000 }],
    });
    store.createAccount({
      id: "demo-saving",
      bankId,
      type: "Saving",
      balanceMinor: 500000,
      owners: [{ userId: customerId, shareBps: 10000 }],
    });
    store.createAccount({
      id: "demo-recipient-current",
      bankId,
      type: "Current",
      balanceMinor: 25000,
      owners: [{ userId: "customer-recipient", shareBps: 10000 }],
    });
    store.addBankAsset({
      id: "demo-cash",
      bankId,
      type: "Cash",
      balanceMinor: 10000000,
    });
    console.log("Demo bank seeded. Customer login id: customer-demo");
  } finally {
    store.close();
  }
}

if (require.main === module) {
  seedDemo().catch((error) => {
    console.error("Failed to seed demo bank:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { seedDemo };
