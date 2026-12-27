const assert = require("node:assert/strict");
const test = require("node:test");
const { BankChatDemo } = require("../BankInfra/Chatbot/bankChatDemo");

test("local Ollama chatbot requires confirmation before calling bank transfer", async (context) => {
  const toolCalls = [];
  const ollamaRequests = [];
  const ollamaResponses = [
    {
      message: {
        role: "assistant",
        tool_calls: [{ function: { name: "get_my_balance", arguments: {} } }],
      },
    },
    { message: { role: "assistant", content: "Your balance is $1,000.00." } },
    {
      message: {
        role: "assistant",
        tool_calls: [{
          function: {
            name: "transfer_money",
            arguments: {
              fromAccountId: "demo-current",
              toAccountId: "demo-recipient-current",
              amount: "25.00",
            },
          },
        }],
      },
    },
    { message: { role: "assistant", content: "The transfer completed successfully." } },
  ];
  const client = {
    async listTools() {
      return {
        tools: [
          {
            name: "get_my_balance",
            description: "Get the signed-in user's balance",
            inputSchema: { type: "object", properties: {}, required: [] },
          },
          {
            name: "transfer_money",
            description: "Transfer money",
            inputSchema: {
              type: "object",
              properties: {
                fromAccountId: { type: "string" },
                toAccountId: { type: "string" },
                amountMinor: { type: "integer" },
                idempotencyKey: { type: "string" },
              },
              required: ["fromAccountId", "toAccountId", "amountMinor", "idempotencyKey"],
            },
          },
        ],
      };
    },
    async callTool(request) {
      toolCalls.push(request);
      if (request.name === "get_my_balance") {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              userId: "customer-demo",
              currency: "USD",
              depositAssetsMinor: 600000,
              loanLiabilitiesMinor: 0,
              creditCardLiabilitiesMinor: 0,
              netPositionMinor: 600000,
              accounts: [
                { accountId: "demo-current", type: "Current", balanceMinor: 100000 },
                { accountId: "demo-saving", type: "Saving", balanceMinor: 500000 },
              ],
            }),
          }],
        };
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            success: true,
            currency: "USD",
            amountMinor: request.arguments.amountMinor,
            fromAccountId: request.arguments.fromAccountId,
            toAccountId: request.arguments.toAccountId,
          }),
        }],
      };
    },
    async close() {},
  };
  const demo = new BankChatDemo({
    client,
    apiUrl: "http://ollama.test",
    model: "test-model",
    fetchImpl: async (url, options) => {
      ollamaRequests.push({ url: url.toString(), body: JSON.parse(options.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ollamaResponses.shift(),
      };
    },
  });
  context.after(() => demo.close());
  await demo.connect();
  await demo.login({ userId: "customer-demo", password: "private-demo-password" });

  const balance = await demo.chat("Show my balance");
  assert.equal(balance.reply, "Your balance is $1,000.00.");
  assert.equal(toolCalls[1].name, "get_my_balance");
  const balanceMessage = ollamaRequests[1].body.messages.find((message) => message.role === "tool");
  assert.match(balanceMessage.content, /\$6,000\.00/);
  assert.doesNotMatch(balanceMessage.content, /600000/);

  const transferProposal = await demo.chat("Transfer $25 to demo-recipient-current");
  assert.equal(transferProposal.confirmation.amountMinor, 2500);
  assert.equal(toolCalls.some((call) => call.name === "transfer_money"), false);
  assert.equal(
    ollamaRequests[0].body.tools.find((tool) => tool.function.name === "transfer_money")
      .function.parameters.required.includes("idempotencyKey"),
    false,
  );

  const transferResult = await demo.confirmTransfer(transferProposal.confirmation.confirmationId);
  assert.equal(transferResult.reply, "The transfer completed successfully.");
  const transferCall = toolCalls.find((call) => call.name === "transfer_money");
  assert.equal(transferCall.arguments.amountMinor, 2500);
  assert.ok(transferCall.arguments.idempotencyKey);
  assert.equal(JSON.stringify(ollamaRequests).includes("private-demo-password"), false);
});
