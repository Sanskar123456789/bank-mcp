const crypto = require("node:crypto");
const path = require("node:path");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const {
  getDefaultEnvironment,
  StdioClientTransport,
} = require("@modelcontextprotocol/sdk/client/stdio.js");
const { HttpError } = require("../Routers/common");

const BANK_TOOLS = new Set(["get_my_balance", "transfer_money"]);

function currencyFractionDigits(currency) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).resolvedOptions().maximumFractionDigits;
}

function formatMinorUnits(amountMinor, currency) {
  const fractionDigits = currencyFractionDigits(currency);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(amountMinor / (10 ** fractionDigits));
}

function toMinorUnits(amount, currency) {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw new TypeError("Transfer amount must be a positive number");
  }
  const factor = 10 ** currencyFractionDigits(currency);
  const scaledAmount = amount * factor;
  const amountMinor = Math.round(scaledAmount);
  if (!Number.isSafeInteger(amountMinor) || Math.abs(scaledAmount - amountMinor) > 1e-8) {
    throw new TypeError("Transfer amount has too many decimal places");
  }
  return amountMinor;
}

function parseMajorAmount(value) {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.length <= 24 && /^\d+(?:\.\d{1,2})?$/.test(value)) {
    return Number(value);
  }
  return Number.NaN;
}

class BankChatDemo {
  constructor({
    apiUrl = process.env.OLLAMA_URL || "http://127.0.0.1:11434",
    model = process.env.OLLAMA_MODEL || "llama3.2:latest",
    fetchImpl = fetch,
    client,
  } = {}) {
    this.apiUrl = new URL(apiUrl);
    this.model = model;
    this.fetchImpl = fetchImpl;
    this.client = client || new Client({ name: "bank-chat-demo", version: "1.0.0" });
    this.transport = null;
    this.connected = Boolean(client);
    this.loggedInUserId = null;
    this.pendingTransfer = null;
    this.messages = [];
    this.tools = [];
  }

  async connect() {
    if (!this.connected) {
      const bankMcpServer = path.join(__dirname, "..", "MCP", "server.js");
      this.transport = new StdioClientTransport({
        command: process.execPath,
        args: [bankMcpServer],
        cwd: path.join(__dirname, "..", ".."),
        env: {
          ...getDefaultEnvironment(),
          BANK_API_URL: process.env.BANK_API_URL || "http://127.0.0.1:3000",
        },
      });
      await this.client.connect(this.transport);
      this.connected = true;
    }

    const { tools } = await this.client.listTools();
    this.tools = tools
      .filter((tool) => BANK_TOOLS.has(tool.name))
      .map((tool) => {
        const parameters = JSON.parse(JSON.stringify(tool.inputSchema));
        if (tool.name === "transfer_money") {
          delete parameters.properties.amountMinor;
          delete parameters.properties.idempotencyKey;
          parameters.properties.amount = {
            type: "number",
            exclusiveMinimum: 0,
            description: "Amount in major currency units, e.g. 25.00 USD means $25.00.",
          };
          parameters.required = parameters.required
            .filter((name) => !["amountMinor", "idempotencyKey"].includes(name))
            .concat("amount");
        }
        return {
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters,
          },
        };
      });

    if (this.tools.length !== BANK_TOOLS.size) {
      throw new Error("The bank MCP server is missing a required balance or transfer tool");
    }
  }

  getStatus() {
    return {
      connected: this.connected,
      loggedIn: Boolean(this.loggedInUserId),
      userId: this.loggedInUserId,
      model: this.model,
    };
  }

  async login({ userId, password }) {
    this.ensureConnected();
    if (typeof userId !== "string" || !userId.trim()) {
      throw new HttpError(400, "userId is required");
    }
    if (typeof password !== "string" || password.length === 0 || password.length > 1024) {
      throw new HttpError(400, "password is required");
    }
    if (this.loggedInUserId) {
      await this.client.callTool({ name: "customer_logout", arguments: {} });
      this.resetSession();
    }

    const result = await this.client.callTool({
      name: "customer_login",
      arguments: { userId: userId.trim(), password },
    });
    if (result.isError) {
      throw new HttpError(401, this.toolText(result));
    }

    this.loggedInUserId = userId.trim();
    this.messages = [{
      role: "system",
      content: [
        "You are a helpful demo assistant for one bank customer.",
        "You can only inspect the signed-in customer's own balance or transfer funds.",
        "Balance tool results are formatted in major currency units, such as $1,000.00.",
        "When asked for a balance, report total deposits and list each owned account; mention debts and net position when present.",
        "For transfers, provide amount in major currency units (dollars), not cents.",
        "Before every transfer, clearly describe the source account, recipient account, and amount.",
        "A transfer is not complete until the customer confirms it in the UI and the transfer tool succeeds.",
        "Only use account IDs supplied by the customer or returned from get_my_balance. Never invent them.",
        "Never ask for, repeat, or send a password to Ollama. Login is handled outside this chat.",
        "Never claim a transfer succeeded unless the transfer tool confirms it.",
      ].join(" "),
    }];
    this.pendingTransfer = null;
    return { userId: this.loggedInUserId };
  }

  async logout() {
    this.ensureConnected();
    if (!this.loggedInUserId) {
      return { loggedOut: true };
    }
    const result = await this.client.callTool({ name: "customer_logout", arguments: {} });
    if (result.isError) {
      throw new HttpError(502, this.toolText(result));
    }
    this.resetSession();
    return { loggedOut: true };
  }

  async chat(message) {
    this.ensureLoggedIn();
    if (this.pendingTransfer) {
      throw new HttpError(409, "Confirm or cancel the pending transfer before sending another message");
    }
    if (typeof message !== "string" || !message.trim() || message.length > 4000) {
      throw new HttpError(400, "message must contain 1 to 4000 characters");
    }

    this.messages.push({ role: "user", content: message.trim() });
    return this.completeAssistantTurn();
  }

  async confirmTransfer(confirmationId) {
    this.ensureLoggedIn();
    const pending = this.pendingTransfer;
    if (!pending || confirmationId !== pending.confirmationId) {
      throw new HttpError(404, "Pending transfer confirmation was not found");
    }

    const result = await this.client.callTool({
      name: "transfer_money",
      arguments: pending.arguments,
    });
    if (result.isError) {
      return {
        reply: `Transfer was not confirmed by the bank: ${this.toolText(result)}. You can retry or cancel.`,
        confirmation: this.transferConfirmation(pending),
      };
    }

    this.pendingTransfer = null;
    this.messages.push({
      role: "tool",
      content: this.modelToolText(pending.toolName, result),
      tool_name: pending.toolName,
    });
    return this.completeAssistantTurn();
  }

  async cancelTransfer(confirmationId) {
    this.ensureLoggedIn();
    const pending = this.pendingTransfer;
    if (!pending || confirmationId !== pending.confirmationId) {
      throw new HttpError(404, "Pending transfer confirmation was not found");
    }

    this.pendingTransfer = null;
    this.messages.push({
      role: "tool",
      content: JSON.stringify({ cancelled: true }),
      tool_name: pending.toolName,
    });
    return this.completeAssistantTurn();
  }

  async completeAssistantTurn() {
    for (let turn = 0; turn < 5; turn += 1) {
      const response = await this.askOllama();
      const assistantMessage = response.message;
      const calls = assistantMessage.tool_calls || [];

      if (calls.length > 1) {
        const reply = "I can handle one banking action at a time. Please ask for one balance lookup or transfer.";
        this.messages.push({ role: "assistant", content: reply });
        return { reply };
      }

      if (calls.length === 0) {
        const reply = assistantMessage.content || "I couldn't form a response. Please try again.";
        this.messages.push({ role: "assistant", content: reply });
        this.trimHistory();
        return { reply };
      }

      const toolCall = calls[0];
      const name = toolCall.function && toolCall.function.name;
      if (!BANK_TOOLS.has(name)) {
        const reply = "I can only look up your balance or prepare a transfer.";
        this.messages.push({ role: "assistant", content: reply });
        return { reply };
      }

      let args;
      try {
        args = typeof toolCall.function.arguments === "string"
          ? JSON.parse(toolCall.function.arguments)
          : toolCall.function.arguments;
      } catch {
        const reply = "The requested banking action had invalid arguments. Please try again.";
        this.messages.push({ role: "assistant", content: reply });
        return { reply };
      }

      this.messages.push(assistantMessage);
      if (name === "transfer_money") {
        const amount = args && parseMajorAmount(args.amount);
        if (
          !args ||
          typeof args.fromAccountId !== "string" ||
          typeof args.toAccountId !== "string" ||
          !Number.isFinite(amount) ||
          amount <= 0
        ) {
          this.messages.pop();
          const reply = "I need valid source and destination account IDs and a positive amount to prepare a transfer.";
          this.messages.push({ role: "assistant", content: reply });
          return { reply };
        }

        const confirmationId = crypto.randomUUID();
        let amountMinor;
        try {
          amountMinor = toMinorUnits(amount, "USD");
        } catch {
          this.messages.pop();
          const reply = "The transfer amount must be a positive USD amount with at most two decimal places.";
          this.messages.push({ role: "assistant", content: reply });
          return { reply };
        }
        this.pendingTransfer = {
          confirmationId,
          toolName: name,
          arguments: {
            fromAccountId: args.fromAccountId,
            toAccountId: args.toAccountId,
            amountMinor,
            idempotencyKey: confirmationId,
          },
        };
        return {
          reply: "Review the transfer details below. No money moves until you confirm.",
          confirmation: this.transferConfirmation(this.pendingTransfer),
        };
      }

      const result = await this.client.callTool({ name, arguments: {} });
      this.messages.push({
        role: "tool",
        content: this.modelToolText(name, result),
        tool_name: name,
      });
    }

    throw new HttpError(502, "The assistant exceeded its tool-call limit");
  }

  async askOllama() {
    let response;
    try {
      response = await this.fetchImpl(new URL("/api/chat", this.apiUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          messages: this.messages,
          tools: this.tools,
          stream: false,
        }),
        signal: AbortSignal.timeout(120000),
      });
    } catch (error) {
      throw new HttpError(502, `Could not connect to local Ollama: ${error.message}`);
    }

    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.error) {
      throw new HttpError(502, result.error || `Ollama returned HTTP ${response.status}`);
    }
    if (!result.message || typeof result.message !== "object") {
      throw new HttpError(502, "Ollama returned an invalid chat response");
    }
    return result;
  }

  toolText(result) {
    const text = (result.content || [])
      .filter((item) => item.type === "text")
      .map((item) => item.text)
      .join("\n");
    return result.isError ? `Bank tool error: ${text}` : text || JSON.stringify(result);
  }

  modelToolText(name, result) {
    const text = this.toolText(result);
    if (result.isError) {
      return text;
    }

    try {
      const value = JSON.parse(text);
      if (name === "get_my_balance") {
        return JSON.stringify({
          currency: value.currency,
          deposits: formatMinorUnits(value.depositAssetsMinor, value.currency),
          loanLiabilities: formatMinorUnits(value.loanLiabilitiesMinor, value.currency),
          creditCardLiabilities: formatMinorUnits(value.creditCardLiabilitiesMinor, value.currency),
          netPosition: formatMinorUnits(value.netPositionMinor, value.currency),
          accounts: value.accounts.map((account) => ({
            accountId: account.accountId,
            type: account.type,
            balance: formatMinorUnits(account.balanceMinor, value.currency),
          })),
        });
      }
      if (name === "transfer_money") {
        return JSON.stringify({
          status: value.replayed ? "already completed" : "completed",
          amount: formatMinorUnits(value.amountMinor, value.currency),
          fromAccountId: value.fromAccountId,
          toAccountId: value.toAccountId,
        });
      }
    } catch {
      return text;
    }
    return text;
  }

  transferConfirmation(pending) {
    return {
      confirmationId: pending.confirmationId,
      fromAccountId: pending.arguments.fromAccountId,
      toAccountId: pending.arguments.toAccountId,
      amountMinor: pending.arguments.amountMinor,
      currency: "USD",
    };
  }

  trimHistory() {
    if (this.messages.length > 40) {
      this.messages = [this.messages[0], ...this.messages.slice(-39)];
    }
  }

  ensureConnected() {
    if (!this.connected) {
      throw new HttpError(503, "Bank MCP server is not connected");
    }
  }

  ensureLoggedIn() {
    this.ensureConnected();
    if (!this.loggedInUserId) {
      throw new HttpError(401, "Please sign in as the demo bank customer first");
    }
  }

  resetSession() {
    this.loggedInUserId = null;
    this.pendingTransfer = null;
    this.messages = [];
  }

  async close() {
    await this.client.close();
  }
}

module.exports = { BankChatDemo };
