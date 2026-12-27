const {
  readJson,
  requireAdmin,
  requiredMinorUnits,
  requiredString,
  sendJson,
} = require("../Routers/common");

function createBank({ store, request, response }) {
  requireAdmin(request);
  return readJson(request).then((body) => {
    const bank = {
      id: requiredString(body.id, "id"),
      name: requiredString(body.name, "name"),
      currency: body.currency === undefined ? "USD" : requiredString(body.currency, "currency"),
    };
    if (bank.currency.length !== 3) {
      throw new TypeError("currency must be a three-letter code");
    }
    store.createBank(bank);
    sendJson(response, 201, bank);
  });
}

function addBankAsset({ store, request, response, params }) {
  requireAdmin(request);
  return readJson(request).then((body) => {
    const asset = {
      id: requiredString(body.id, "id"),
      bankId: params.bankId,
      type: requiredString(body.type, "type"),
      balanceMinor: requiredMinorUnits(body.balanceMinor, "balanceMinor"),
    };
    store.addBankAsset(asset);
    sendJson(response, 201, asset);
  });
}

function getBankAssets({ store, request, response, params }) {
  requireAdmin(request);
  sendJson(response, 200, store.getBankAssetSummary(params.bankId));
}

module.exports = { addBankAsset, createBank, getBankAssets };
