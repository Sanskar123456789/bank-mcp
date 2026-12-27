const crypto = require("node:crypto");
const {
  HttpError,
  getBearerToken,
  hashToken,
  readJson,
  requireCustomer,
  requiredString,
  sendJson,
  sendNoContent,
} = require("../Routers/common");
const { derivePasswordHash, verifyPasswordHash } = require("../Security/passwords");

const TOKEN_LIFETIME_SECONDS = 12 * 60 * 60;
const DUMMY_SALT = "bank-api-login-dummy-salt";
const DUMMY_HASH = "0".repeat(128);

async function login({ store, request, response }) {
  const body = await readJson(request);
  const userId = requiredString(body.userId, "userId");
  if (typeof body.password !== "string" || body.password.length === 0 || body.password.length > 1024) {
    throw new HttpError(400, "password is required and must be at most 1024 characters");
  }

  const credentials = store.getCustomerCredentials(userId);
  const passwordHash = await derivePasswordHash(
    body.password,
    credentials ? credentials.password_salt : DUMMY_SALT,
  );
  const validPassword = verifyPasswordHash(
    passwordHash.toString("hex"),
    credentials ? credentials.password_hash : DUMMY_HASH,
  );
  if (!credentials || !validPassword) {
    throw new HttpError(401, "Invalid customer credentials");
  }

  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Math.floor(Date.now() / 1000) + TOKEN_LIFETIME_SECONDS;
  store.addCustomerToken({
    tokenHash: hashToken(token),
    userId: credentials.user_id,
    expiresAt,
  });
  sendJson(response, 200, {
    tokenType: "Bearer",
    accessToken: token,
    expiresAt,
  });
}

function logout({ store, request, response }) {
  requireCustomer(store, request);
  store.removeCustomerToken(hashToken(getBearerToken(request)));
  sendNoContent(response);
}

module.exports = { login, logout };
