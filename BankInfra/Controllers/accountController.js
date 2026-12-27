const {
  readJson,
  requireAdmin,
  requireCustomer,
  HttpError,
  requiredMinorUnits,
  requiredString,
  sendJson,
} = require("../Routers/common");

function createAccount({ store, request, response, params }) {
  requireAdmin(request);
  return readJson(request).then((body) => {
    if (!Array.isArray(body.owners) || body.owners.length === 0) {
      throw new TypeError("owners must contain at least one account owner");
    }
    const account = {
      id: requiredString(body.id, "id"),
      bankId: params.bankId,
      type: requiredString(body.type, "type"),
      balanceMinor: body.balanceMinor === undefined
        ? 0
        : requiredMinorUnits(body.balanceMinor, "balanceMinor"),
      owners: body.owners.map((owner) => ({
        userId: requiredString(owner.userId, "owner userId"),
        shareBps: requiredMinorUnits(owner.shareBps, "owner shareBps"),
      })),
    };
    store.createAccount(account);
    sendJson(response, 201, account);
  });
}

function transferMoney({ store, request, response, params }) {
  const customer = requireCustomer(store, request);
  return readJson(request).then((body) => {
    const toAccountId = requiredString(body.toAccountId, "toAccountId");
    const idempotencyKey = requiredString(body.idempotencyKey, "idempotencyKey");
    if (idempotencyKey.length > 128) {
      throw new HttpError(400, "idempotencyKey must be at most 128 characters");
    }
    const amountMinor = requiredMinorUnits(body.amountMinor, "amountMinor");
    if (amountMinor === 0) {
      throw new HttpError(400, "amountMinor must be greater than zero");
    }
    const transfer = store.transferFunds({
      fromAccountId: params.accountId,
      toAccountId,
      userId: customer.user_id,
      amountMinor,
      idempotencyKey,
    });
    sendJson(response, 201, transfer);
  });
}

module.exports = { createAccount, transferMoney };
