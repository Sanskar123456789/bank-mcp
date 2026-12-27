const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { z } = require("zod");

function createBankMcpServer({
  apiBaseUrl = process.env.BANK_API_URL || "http://127.0.0.1:3000",
  fetchImpl = fetch,
} = {}) {
  const baseUrl = new URL(apiBaseUrl);
  if (!["http:", "https:"].includes(baseUrl.protocol)) {
    throw new TypeError("BANK_API_URL must use HTTP or HTTPS");
  }

  const mcpServer = new McpServer({
    name: "bank-infrastructure",
    version: "1.0.0",
  });
  let customerSession = null;

  async function callApi(path, { method = "GET", body, customerToken } = {}) {
    const headers = {};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (customerToken) {
      headers.authorization = `Bearer ${customerToken}`;
    }

    const response = await fetchImpl(new URL(path, baseUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const responseText = await response.text();
    let result;
    if (responseText) {
      try {
        result = JSON.parse(responseText);
      } catch {
        result = responseText;
      }
    }
    if (!response.ok) {
      const message = result && typeof result === "object" && result.error
        ? result.error
        : `Bank API returned HTTP ${response.status}`;
      throw new Error(message);
    }
    return result;
  }

  async function asToolResult(action) {
    try {
      const result = await action();
      return {
        content: [{ type: "text", text: JSON.stringify(result ?? { success: true }) }],
      };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: error instanceof Error ? error.message : "Bank API request failed" }],
      };
    }
  }

  mcpServer.registerTool(
    "customer_login",
    {
      title: "Customer login",
      description: "Authenticate as a bank customer. The bearer token stays inside this MCP process.",
      inputSchema: {
        userId: z.string().min(1),
        password: z.string().min(1).max(1024),
      },
    },
    async ({ userId, password }) =>
      asToolResult(async () => {
        const session = await callApi("/auth/login", {
          method: "POST",
          body: { userId, password },
        });
        customerSession = { userId, accessToken: session.accessToken, expiresAt: session.expiresAt };
        return { userId, expiresAt: session.expiresAt };
      }),
  );

  mcpServer.registerTool(
    "get_my_balance",
    {
      title: "Get my balance",
      description: "Get balances and debts only for the customer currently logged in to this MCP session.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      asToolResult(() => {
        if (!customerSession) {
          throw new Error("Log in with customer_login before requesting your balance");
        }
        return callApi(`/customers/${encodeURIComponent(customerSession.userId)}/position`, {
          customerToken: customerSession.accessToken,
        });
      }),
  );

  mcpServer.registerTool(
    "transfer_money",
    {
      title: "Transfer money",
      description: "Transfer minor currency units from your Current or Saving account to another account at this bank.",
      inputSchema: {
        fromAccountId: z.string().min(1),
        toAccountId: z.string().min(1),
        amountMinor: z.number().int().positive(),
        idempotencyKey: z.string().min(1).max(128),
      },
    },
    ({ fromAccountId, toAccountId, amountMinor, idempotencyKey }) =>
      asToolResult(() => {
        if (!customerSession) {
          throw new Error("Log in with customer_login before transferring money");
        }
        return callApi(`/accounts/${encodeURIComponent(fromAccountId)}/transfers`, {
          method: "POST",
          body: { toAccountId, amountMinor, idempotencyKey },
          customerToken: customerSession.accessToken,
        });
      }),
  );

  mcpServer.registerTool(
    "customer_logout",
    {
      title: "Customer logout",
      description: "Revoke the current customer bearer token and clear this MCP process's login.",
      inputSchema: {},
    },
    () =>
      asToolResult(async () => {
        if (!customerSession) {
          throw new Error("There is no logged-in customer");
        }
        await callApi("/auth/logout", {
          method: "POST",
          customerToken: customerSession.accessToken,
        });
        customerSession = null;
        return { success: true };
      }),
  );

  return mcpServer;
}

async function main() {
  const server = createBankMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Failed to start bank MCP server:", error);
    process.exitCode = 1;
  });
}

module.exports = { createBankMcpServer };
