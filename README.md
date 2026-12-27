# BankMCP Demo

A single-bank SQLite demo with a REST API, MCP tools, and a browser chatbot powered by a local Ollama model.

## What it demonstrates

- Users can own multiple accounts; accounts can have multiple owners.
- Account types are `Current`, `Loan`, `Credit Card`, and `Saving`.
- Bank asset totals and individual customer positions are calculated from the SQLite models.
- Customers can sign in, view only their own position, and transfer money between eligible accounts.
- Transfers are atomic, use an idempotency key, and require confirmation in the chatbot before execution.
- Passwords are scrypt-hashed. The local chatbot sends passwords to the bank API for sign-in, not to Ollama.

## Requirements

- Node.js 22.5 or later (`node:sqlite` is used; Node may print an experimental-feature warning).
- Ollama running locally with a tool-capable chat model. The default is `llama3.2:latest`.

Install the Node dependencies:

```powershell
npm install
```

If needed, install and start Ollama, then download the default model:

```powershell
ollama pull llama3.2
ollama serve
```

## Configure the local environment

Create a root `.env` file. `.env` is ignored by Git; don't commit passwords or API keys.

```dotenv
DEMO_CUSTOMER_PASSWORD=replace-with-a-password-of-at-least-12-characters
BANK_API_URL=http://127.0.0.1:3000
OLLAMA_URL=http://127.0.0.1:11434
OLLAMA_MODEL=llama3.2:latest
PORT=3000
CHATBOT_PORT=3030
# Optional: BANK_DB_PATH=C:\path\to\bank.sqlite
# Optional for administrative REST endpoints: BANK_ADMIN_API_KEY=use-a-long-random-key
```

The npm scripts load `.env` automatically. The demo password must be between 12 and 1024 characters.

## Seed the demo bank

Run this once against a fresh database:

```powershell
npm run seed:demo
```

By default, the database is `bank.sqlite` in the project root. `BANK_DB_PATH` can point to another SQLite file. The seed creates:

| Record | Starting amount |
| --- | ---: |
| `customer-demo` / `demo-current` (Current) | $1,000.00 |
| `customer-demo` / `demo-saving` (Saving) | $5,000.00 |
| `customer-recipient` / `demo-recipient-current` (Current) | $250.00 |
| Demo Bank cash asset | $100,000.00 |

The seeded customer's password is the value of `DEMO_CUSTOMER_PASSWORD` in `.env`. The recipient account is available for transfer demonstrations.

## Run the demo

Start the REST API in one terminal:

```powershell
npm run start:api
```

Start the browser chatbot in a second terminal:

```powershell
npm run start:chatbot
```

Open [http://127.0.0.1:3030](http://127.0.0.1:3030), then sign in with customer ID `customer-demo` and the password from `.env`.

Try:

- “Show my balance and list my accounts.”
- “Transfer $25 from demo-current to demo-recipient-current.”

For transfers, review the account IDs and amount in the confirmation card, then click **Confirm**. Click **Cancel** to abandon the transfer. Amounts in the chatbot are expressed in dollars; the API stores USD in integer cents (for example, `$25.00` is `2500` minor units).

## MCP tools

The browser chatbot starts its own child MCP client and bank MCP server connection. You don't need to start `npm run start:mcp` separately for the browser demo.

The MCP server exposes these customer tools:

- `customer_login`
- `get_my_balance`
- `transfer_money`
- `customer_logout`

VS Code can also connect directly to the bank MCP server through [`.vscode/mcp.json`](.vscode/mcp.json). Start the REST API first; this direct MCP connection uses the API URL configured in that file.

## REST API overview

Customer endpoints use a bearer token from `POST /auth/login`:

- `POST /auth/logout`
- `GET /customers/:userId/position` (the signed-in customer can only access their own position)
- `POST /accounts/:accountId/transfers` with `toAccountId`, `amountMinor`, and `idempotencyKey`

Administrative endpoints require the `x-admin-key` header matching `BANK_ADMIN_API_KEY`:

- `POST /banks`
- `POST /banks/:bankId/customers`
- `POST /banks/:bankId/accounts`
- `POST /banks/:bankId/assets`
- `GET /banks/:bankId/assets`

Transfers are limited to same-bank `Current` and `Saving` accounts, require a solely owned source account, and cannot overdraw it.

## Tests

```powershell
npm test
```

The tests cover the SQLite models, API authentication and transfers, MCP tool wiring, and chatbot transfer confirmation.
