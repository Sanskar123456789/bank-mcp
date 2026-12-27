const assert = require("node:assert/strict");
const test = require("node:test");
const { BankStore } = require("../BankInfra/DataModels/bankStore");

test("stores multi-owner accounts and reports bank and customer totals", (context) => {
  const store = new BankStore({ filename: ":memory:" });
  context.after(() => store.close());

  store.createBank({ id: "bank-1", name: "Example Bank", currency: "USD" });
  store.addUser({ id: "user-1", bankId: "bank-1", name: "Alex" });
  store.addUser({ id: "user-2", bankId: "bank-1", name: "Sam" });

  store.createAccount({
    id: "saving-1",
    bankId: "bank-1",
    type: "Saving",
    balanceMinor: 10001,
    owners: [
      { userId: "user-1", shareBps: 5000 },
      { userId: "user-2", shareBps: 5000 },
    ],
  });
  store.createAccount({
    id: "loan-1",
    bankId: "bank-1",
    type: "Loan",
    balanceMinor: 20000,
    owners: [{ userId: "user-1", shareBps: 10000 }],
  });
  store.createAccount({
    id: "card-1",
    bankId: "bank-1",
    type: "Credit Card",
    balanceMinor: 3000,
    owners: [{ userId: "user-1", shareBps: 10000 }],
  });
  store.createAccount({
    id: "current-1",
    bankId: "bank-1",
    type: "Current",
    balanceMinor: 5000,
    owners: [{ userId: "user-2", shareBps: 10000 }],
  });
  store.addBankAsset({ id: "cash-1", bankId: "bank-1", type: "Cash", balanceMinor: 40000 });

  assert.deepEqual(store.getBankAssetSummary("bank-1"), {
    bankId: "bank-1",
    currency: "USD",
    totalsByType: {
      Cash: 40000,
      Securities: 0,
      Other: 0,
      LoanReceivables: 20000,
      CreditCardReceivables: 3000,
    },
    totalAssetsMinor: 63000,
  });
  assert.equal(store.getUserPosition("user-1").depositAssetsMinor, 5001);
  assert.equal(store.getUserPosition("user-1").loanLiabilitiesMinor, 20000);
  assert.equal(store.getUserPosition("user-1").creditCardLiabilitiesMinor, 3000);
  assert.equal(store.getUserPosition("user-1").netPositionMinor, -17999);
  assert.equal(store.getUserPosition("user-2").depositAssetsMinor, 10000);
});

test("rejects account ownership shares that do not total 100 percent", (context) => {
  const store = new BankStore({ filename: ":memory:" });
  context.after(() => store.close());
  store.createBank({ id: "bank-1", name: "Example Bank" });
  store.addUser({ id: "user-1", bankId: "bank-1", name: "Alex" });

  assert.throws(
    () =>
      store.createAccount({
        id: "account-1",
        bankId: "bank-1",
        type: "Current",
        owners: [{ userId: "user-1", shareBps: 5000 }],
      }),
    /ownership shares must total 10000 basis points/,
  );
});
