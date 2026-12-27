const accountController = require("../Controllers/accountController");
const authController = require("../Controllers/authController");
const bankController = require("../Controllers/bankController");
const customerController = require("../Controllers/customerController");
const {
  createRateLimiter,
  HttpError,
  sendError,
} = require("./common");

const loginRateLimit = createRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });

const routes = [
  { method: "POST", path: /^\/auth\/login$/, controller: authController.login, rateLimited: true },
  { method: "POST", path: /^\/auth\/logout$/, controller: authController.logout },
  { method: "POST", path: /^\/banks$/, controller: bankController.createBank },
  { method: "POST", path: /^\/banks\/(?<bankId>[^/]+)\/customers$/, controller: customerController.createCustomer },
  { method: "POST", path: /^\/banks\/(?<bankId>[^/]+)\/accounts$/, controller: accountController.createAccount },
  { method: "POST", path: /^\/accounts\/(?<accountId>[^/]+)\/transfers$/, controller: accountController.transferMoney },
  { method: "POST", path: /^\/banks\/(?<bankId>[^/]+)\/assets$/, controller: bankController.addBankAsset },
  { method: "GET", path: /^\/banks\/(?<bankId>[^/]+)\/assets$/, controller: bankController.getBankAssets },
  { method: "GET", path: /^\/customers\/(?<userId>[^/]+)\/position$/, controller: customerController.getCustomerPosition },
];

function createRouter({ store }) {
  return async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      const route = routes.find((candidate) => candidate.method === request.method && candidate.path.test(pathname));
      if (!route) {
        throw new HttpError(404, "API route not found");
      }
      const match = route.path.exec(pathname);
      const params = Object.fromEntries(
        Object.entries(match.groups || {}).map(([name, value]) => [name, decodeURIComponent(value)]),
      );
      if (route.rateLimited) {
        loginRateLimit(request);
      }
      await route.controller({ store, request, response, params });
    } catch (error) {
      sendError(response, error instanceof URIError ? new HttpError(400, "Invalid path encoding") : error);
    }
  };
}

module.exports = { createRouter };
