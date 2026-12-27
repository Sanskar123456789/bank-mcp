const assert = require("node:assert/strict");
const test = require("node:test");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");
const { createBankMcpServer } = require("../BankInfra/MCP/server");

test("MCP tools expose the REST API and keep customer tokens server-side", async (context) => {
  const requests = [];
  const server = createBankMcpServer({
    apiBaseUrl: "http://bank-api.test",
    fetchImpl: async (url, options) => {
      requests.push({ url: url.toString(), options });
      const payload = url.pathname === "/auth/login"
        ? { accessToken: "secret-access-token", expiresAt: 123 }
        : url.pathname.endsWith("/position")
          ? { userId: "customer-1", netPositionMinor: 1200 }
          : { transferId: "transfer-1", amountMinor: 300 };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      };
    },
  });
  const client = new Client({ name: "bank-mcp-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  context.after(async () => {
    await client.close();
    await server.close();
  });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    ["customer_login", "customer_logout", "get_my_balance", "transfer_money"].sort(),
  );

  const login = await client.callTool({
    name: "customer_login",
    arguments: { userId: "customer-1", password: "example-customer-password" },
  });
  assert.equal(JSON.stringify(login).includes("secret-access-token"), false);

  await client.callTool({
    name: "transfer_money",
    arguments: {
      fromAccountId: "current-1",
      toAccountId: "recipient-1",
      amountMinor: 300,
      idempotencyKey: "client-transfer-1",
    },
  });
  assert.equal(requests[1].options.headers.authorization, "Bearer secret-access-token");
  assert.equal(requests[1].url, "http://bank-api.test/accounts/current-1/transfers");
  assert.equal(JSON.parse(requests[1].options.body).idempotencyKey, "client-transfer-1");

  await client.callTool({ name: "get_my_balance", arguments: {} });
  assert.equal(requests[2].options.headers.authorization, "Bearer secret-access-token");
  assert.equal(requests[2].url, "http://bank-api.test/customers/customer-1/position");
});
