const crypto = require("node:crypto");
const {
  HttpError,
  readJson,
  requireAdmin,
  requireCustomer,
  requiredString,
  sendJson,
} = require("../Routers/common");
const { derivePasswordHash } = require("../Security/passwords");

function createCustomer({ store, request, response, params }) {
  requireAdmin(request);
  return readJson(request).then(async (body) => {
    const id = requiredString(body.id, "id");
    const name = requiredString(body.name, "name");
    if (typeof body.password !== "string" || body.password.length < 12 || body.password.length > 1024) {
      throw new HttpError(400, "password must be between 12 and 1024 characters");
    }
    const passwordSalt = crypto.randomBytes(16).toString("hex");
    const passwordHash = (await derivePasswordHash(body.password, passwordSalt)).toString("hex");
    store.addCustomer({
      id,
      bankId: params.bankId,
      name,
      passwordSalt,
      passwordHash,
    });
    sendJson(response, 201, { id, bankId: params.bankId, name });
  });
}

function getCustomerPosition({ store, request, response, params }) {
  requireCustomer(store, request, params.userId);
  sendJson(response, 200, store.getUserPosition(params.userId));
}

module.exports = { createCustomer, getCustomerPosition };
