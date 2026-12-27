const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const KEY_LENGTH = 64;

async function derivePasswordHash(password, salt) {
  return scrypt(password, salt, KEY_LENGTH);
}

function verifyPasswordHash(actualHash, expectedHash) {
  const actual = Buffer.from(actualHash, "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = { derivePasswordHash, verifyPasswordHash };
