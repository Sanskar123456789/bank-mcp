const assert = require("node:assert/strict");
const test = require("node:test");
const { BankStore } = require("../BankInfra/DataModels/bankStore");
const { createServer } = require("../BankInfra/apiServer");

async function sendJson(baseUrl, path, method, body, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? undefined : await response.json();
  return { response, data };
}

test("admin APIs and customer authorization work end to end", async (context) => {
  const previousAdminKey = process.env.BANK_ADMIN_API_KEY;
  process.env.BANK_ADMIN_API_KEY = "test-admin-key-with-sufficient-length";
  const store = new BankStore({ filename: ":memory:" });
  const server = createServer({ store });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminHeaders = { "x-admin-key": process.env.BANK_ADMIN_API_KEY };

  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    store.close();
    if (previousAdminKey === undefined) {
      delete process.env.BANK_ADMIN_API_KEY;
    } else {
      process.env.BANK_ADMIN_API_KEY = previousAdminKey;
    }
  });

  const deniedAdminRequest = await sendJson(baseUrl, "/banks", "POST", {
    id: "bank-1",
    name: "Example Bank",
  });
  assert.equal(deniedAdminRequest.response.status, 401);

  const bank = await sendJson(
    baseUrl,
    "/banks",
    "POST",
    { id: "bank-1", name: "Example Bank", currency: "USD" },
    adminHeaders,
  );
  assert.equal(bank.response.status, 201);

  for (const [id, name] of [["user-1", "Alex"], ["user-2", "Sam"]]) {
    const customer = await sendJson(
      baseUrl,
      "/banks/bank-1/customers",
      "POST",
      { id, name, password: "a-secure-customer-password" },
      adminHeaders,
    );
    assert.equal(customer.response.status, 201);
  }

  const account = await sendJson(
    baseUrl,
    "/banks/bank-1/accounts",
    "POST",
    {
      id: "saving-1",
      type: "Saving",
      balanceMinor: 12500,
      owners: [{ userId: "user-1", shareBps: 10000 }],
    },
    adminHeaders,
  );
  assert.equal(account.response.status, 201);
  const loan = await sendJson(
    baseUrl,
    "/banks/bank-1/accounts",
    "POST",
    {
      id: "loan-1",
      type: "Loan",
      balanceMinor: 3000,
      owners: [{ userId: "user-1", shareBps: 10000 }],
    },
    adminHeaders,
  );
  assert.equal(loan.response.status, 201);
  const recipientAccount = await sendJson(
    baseUrl,
    "/banks/bank-1/accounts",
    "POST",
    {
      id: "current-2",
      type: "Current",
      balanceMinor: 5000,
      owners: [{ userId: "user-2", shareBps: 10000 }],
    },
    adminHeaders,
  );
  assert.equal(recipientAccount.response.status, 201);
  const sharedAccount = await sendJson(
    baseUrl,
    "/banks/bank-1/accounts",
    "POST",
    {
      id: "shared-current",
      type: "Current",
      balanceMinor: 0,
      owners: [
        { userId: "user-1", shareBps: 5000 },
        { userId: "user-2", shareBps: 5000 },
      ],
    },
    adminHeaders,
  );
  assert.equal(sharedAccount.response.status, 201);
  await sendJson(
    baseUrl,
    "/banks/bank-1/assets",
    "POST",
    { id: "cash-1", type: "Cash", balanceMinor: 50000 },
    adminHeaders,
  );

  const login = await sendJson(baseUrl, "/auth/login", "POST", {
    userId: "user-1",
    password: "a-secure-customer-password",
  });
  assert.equal(login.response.status, 200);
  const customerHeaders = { authorization: `Bearer ${login.data.accessToken}` };

  const transfer = await sendJson(
    baseUrl,
    "/accounts/saving-1/transfers",
    "POST",
    { toAccountId: "current-2", amountMinor: 2500, idempotencyKey: "transfer-user1-001" },
    customerHeaders,
  );
  assert.equal(transfer.response.status, 201);
  assert.equal(transfer.data.amountMinor, 2500);
  const transferRetry = await sendJson(
    baseUrl,
    "/accounts/saving-1/transfers",
    "POST",
    { toAccountId: "current-2", amountMinor: 2500, idempotencyKey: "transfer-user1-001" },
    customerHeaders,
  );
  assert.equal(transferRetry.response.status, 201);
  assert.equal(transferRetry.data.replayed, true);
  const sharedAccountTransfer = await sendJson(
    baseUrl,
    "/accounts/shared-current/transfers",
    "POST",
    { toAccountId: "current-2", amountMinor: 100, idempotencyKey: "shared-account-transfer" },
    customerHeaders,
  );
  assert.equal(sharedAccountTransfer.response.status, 403);

  const position = await sendJson(
    baseUrl,
    "/customers/user-1/position",
    "GET",
    undefined,
    customerHeaders,
  );
  assert.equal(position.response.status, 200);
  assert.equal(position.data.depositAssetsMinor, 10000);
  assert.equal(position.data.loanLiabilitiesMinor, 3000);
  assert.equal(position.data.netPositionMinor, 7000);

  const recipientLogin = await sendJson(baseUrl, "/auth/login", "POST", {
    userId: "user-2",
    password: "a-secure-customer-password",
  });
  const unauthorizedTransfer = await sendJson(
    baseUrl,
    "/accounts/saving-1/transfers",
    "POST",
    { toAccountId: "current-2", amountMinor: 100, idempotencyKey: "transfer-user2-001" },
    { authorization: `Bearer ${recipientLogin.data.accessToken}` },
  );
  assert.equal(unauthorizedTransfer.response.status, 403);

  const crossCustomerPosition = await sendJson(
    baseUrl,
    "/customers/user-2/position",
    "GET",
    undefined,
    customerHeaders,
  );
  assert.equal(crossCustomerPosition.response.status, 403);

  const bankAssets = await sendJson(
    baseUrl,
    "/banks/bank-1/assets",
    "GET",
    undefined,
    adminHeaders,
  );
  assert.equal(bankAssets.response.status, 200);
  assert.equal(bankAssets.data.totalAssetsMinor, 53000);

  const logout = await sendJson(baseUrl, "/auth/logout", "POST", undefined, customerHeaders);
  assert.equal(logout.response.status, 204);
  const afterLogout = await sendJson(
    baseUrl,
    "/customers/user-1/position",
    "GET",
    undefined,
    customerHeaders,
  );
  assert.equal(afterLogout.response.status, 401);
});
