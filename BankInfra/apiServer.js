const http = require("node:http");
const { BankStore } = require("./DataModels/bankStore");
const { createRouter } = require("./Routers");

function createServer({ store = new BankStore() } = {}) {
  return http.createServer(createRouter({ store }));
}

module.exports = { createServer };
