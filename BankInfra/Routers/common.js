const crypto = require("node:crypto");

const MAX_BODY_BYTES = 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, value) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function sendNoContent(response) {
  response.writeHead(204);
  response.end();
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
    } else {
      chunks.push(chunk);
    }
  }
  if (tooLarge) {
    throw new HttpError(413, "Request body is too large");
  }
  if (!chunks.length) {
    return {};
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
}

function requireAdmin(request) {
  const expectedKey = process.env.BANK_ADMIN_API_KEY;
  if (!expectedKey) {
    throw new HttpError(503, "Administrative API key is not configured");
  }

  const suppliedKey = request.headers["x-admin-key"];
  if (typeof suppliedKey !== "string") {
    throw new HttpError(401, "Administrative authorization is required");
  }
  const expected = Buffer.from(expectedKey);
  const supplied = Buffer.from(suppliedKey);
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
    throw new HttpError(401, "Administrative authorization is invalid");
  }
}

function getBearerToken(request) {
  const authorization = request.headers.authorization;
  const match = typeof authorization === "string" && /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization);
  if (!match) {
    throw new HttpError(401, "Customer bearer token is required");
  }
  return match[1];
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function createRateLimiter({ limit, windowMs }) {
  const attempts = new Map();
  return (request) => {
    const now = Date.now();
    const key = request.socket.remoteAddress || "unknown";
    let record = attempts.get(key);
    if (!record || now - record.startedAt >= windowMs) {
      record = { startedAt: now, count: 0 };
      attempts.set(key, record);
    }
    if (record.count >= limit) {
      throw new HttpError(429, "Too many login attempts; try again later");
    }
    record.count += 1;
    if (attempts.size > 10_000) {
      for (const [address, entry] of attempts) {
        if (now - entry.startedAt >= windowMs) {
          attempts.delete(address);
        }
      }
    }
  };
}

function requireCustomer(store, request, requestedUserId) {
  const token = getBearerToken(request);
  const customer = store.getCustomerByToken(hashToken(token), Math.floor(Date.now() / 1000));
  if (!customer) {
    throw new HttpError(401, "Customer token is invalid or expired");
  }
  if (requestedUserId && customer.user_id !== requestedUserId) {
    throw new HttpError(403, "Customers may only access their own information");
  }
  request.customer = customer;
  request.customerToken = token;
  return customer;
}

function sendError(response, error) {
  if (response.headersSent) {
    response.destroy();
    return;
  }

  if (error instanceof HttpError) {
    sendJson(response, error.status, { error: error.message });
    return;
  }
  if (Number.isInteger(error && error.status) && error.status >= 400 && error.status <= 599) {
    sendJson(response, error.status, { error: error.message });
    return;
  }
  if (error instanceof TypeError) {
    sendJson(response, 400, { error: error.message });
    return;
  }
  if (error && typeof error.code === "string" && error.code.startsWith("ERR_SQLITE_CONSTRAINT")) {
    if (error.code.includes("UNIQUE") || error.code.includes("PRIMARYKEY")) {
      sendJson(response, 409, { error: "A record with the supplied id already exists" });
      return;
    }
    if (error.code.includes("FOREIGNKEY")) {
      sendJson(response, 404, { error: "A referenced bank, user, or account does not exist" });
      return;
    }
    sendJson(response, 400, { error: "The supplied data violates a data constraint" });
    return;
  }

  console.error(error);
  sendJson(response, 500, { error: "Internal server error" });
}

function requiredString(value, name) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(400, `${name} is required`);
  }
  return value.trim();
}

function requiredMinorUnits(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, `${name} must be a non-negative integer in minor currency units`);
  }
  return value;
}

module.exports = {
  HttpError,
  createRateLimiter,
  getBearerToken,
  hashToken,
  readJson,
  requireAdmin,
  requireCustomer,
  requiredMinorUnits,
  requiredString,
  sendError,
  sendJson,
  sendNoContent,
};
