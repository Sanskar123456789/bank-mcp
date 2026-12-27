const { BankStore } = require("./BankInfra/DataModels/bankStore");
const { createServer } = require("./BankInfra/apiServer");

if (require.main === module) {
  const store = new BankStore();
  const server = createServer({ store });

  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => {
    console.log(`Bank API listening on port ${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      store.close();
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

module.exports = { BankStore, createServer };
