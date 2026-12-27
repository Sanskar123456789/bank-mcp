const loginPanel = document.querySelector("#login-panel");
const chatPanel = document.querySelector("#chat-panel");
const loginForm = document.querySelector("#login-form");
const loginButton = document.querySelector("#login-button");
const loginError = document.querySelector("#login-error");
const logoutButton = document.querySelector("#logout-button");
const chatForm = document.querySelector("#chat-form");
const messageInput = document.querySelector("#message-input");
const sendButton = document.querySelector("#send-button");
const messages = document.querySelector("#messages");
const confirmationArea = document.querySelector("#confirmation-area");
const modelName = document.querySelector("#model-name");

function appendMessage(role, text, { thinking = false } = {}) {
  const row = document.createElement("div");
  row.className = `message ${role}${thinking ? " thinking" : ""}`;
  const avatar = document.createElement("div");
  avatar.className = "message-avatar";
  avatar.textContent = role === "user" ? "Y" : "✦";
  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  bubble.textContent = text;
  row.append(avatar, bubble);
  messages.append(row);
  messages.scrollTop = messages.scrollHeight;
  return row;
}

async function postJson(path, body = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    throw new Error(result.error || `Request failed (${response.status})`);
  }
  return result;
}

function showConfirmation(confirmation) {
  confirmationArea.replaceChildren();
  const card = document.createElement("div");
  card.className = "confirmation-card";
  const details = document.createElement("div");
  details.className = "confirmation-details";
  const heading = document.createElement("strong");
  heading.textContent = `Confirm ${new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: confirmation.currency || "USD",
  }).format(confirmation.amountMinor / 100)} transfer`;
  const description = document.createElement("span");
  description.textContent = `${confirmation.fromAccountId} → ${confirmation.toAccountId}`;
  details.append(heading, description);
  const actions = document.createElement("div");
  actions.className = "confirmation-actions";
  const confirmButton = document.createElement("button");
  confirmButton.className = "confirm-button";
  confirmButton.type = "button";
  confirmButton.textContent = "Confirm";
  const cancelButton = document.createElement("button");
  cancelButton.className = "cancel-button";
  cancelButton.type = "button";
  cancelButton.textContent = "Cancel";
  actions.append(confirmButton, cancelButton);
  card.append(details, actions);
  confirmationArea.append(card);

  confirmButton.addEventListener("click", async () => {
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    try {
      const result = await postJson("/api/transfer/confirm", {
        confirmationId: confirmation.confirmationId,
      });
      confirmationArea.replaceChildren();
      appendMessage("assistant", result.reply);
      if (result.confirmation) {
        showConfirmation(result.confirmation);
      }
    } catch (error) {
      confirmButton.disabled = false;
      cancelButton.disabled = false;
      appendMessage("assistant", error.message);
    }
  });

  cancelButton.addEventListener("click", async () => {
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    try {
      const result = await postJson("/api/transfer/cancel", {
        confirmationId: confirmation.confirmationId,
      });
      confirmationArea.replaceChildren();
      appendMessage("assistant", result.reply);
    } catch (error) {
      confirmButton.disabled = false;
      cancelButton.disabled = false;
      appendMessage("assistant", error.message);
    }
  });
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  loginButton.disabled = true;
  try {
    const userId = loginForm.elements.userId.value;
    const password = loginForm.elements.password.value;
    const result = await postJson("/api/login", { userId, password });
    loginForm.elements.password.value = "";
    loginPanel.hidden = true;
    chatPanel.hidden = false;
    logoutButton.hidden = false;
    modelName.textContent = "OLLAMA";
    appendMessage(
      "assistant",
      `Welcome, ${result.userId}. I can show your balance or help prepare a transfer. Transfers always wait for your confirmation.`,
    );
    messageInput.focus();
  } catch (error) {
    loginError.textContent = error.message;
  } finally {
    loginButton.disabled = false;
  }
});

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    await postJson("/api/logout");
    messages.replaceChildren();
    confirmationArea.replaceChildren();
    chatPanel.hidden = true;
    loginPanel.hidden = false;
    logoutButton.hidden = true;
    loginError.textContent = "";
  } catch (error) {
    appendMessage("assistant", error.message);
  } finally {
    logoutButton.disabled = false;
  }
});

chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = messageInput.value.trim();
  if (!message) return;
  appendMessage("user", message);
  messageInput.value = "";
  sendButton.disabled = true;
  const thinking = appendMessage("assistant", "Checking with your local assistant…", { thinking: true });
  try {
    const result = await postJson("/api/chat", { message });
    thinking.remove();
    appendMessage("assistant", result.reply);
    if (result.confirmation) {
      showConfirmation(result.confirmation);
    }
  } catch (error) {
    thinking.remove();
    appendMessage("assistant", error.message);
  } finally {
    sendButton.disabled = false;
    messageInput.focus();
  }
});

document.querySelectorAll(".suggestion").forEach((button) => {
  button.addEventListener("click", () => {
    messageInput.value = button.dataset.prompt;
    chatForm.requestSubmit();
  });
});

messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

fetch("/api/status")
  .then((response) => response.json())
  .then((status) => {
    modelName.textContent = status.model.toUpperCase();
    if (status.loggedIn) {
      loginPanel.hidden = true;
      chatPanel.hidden = false;
      logoutButton.hidden = false;
      appendMessage("assistant", "Welcome back. What would you like to check?");
    }
  })
  .catch(() => {
    loginError.textContent = "Could not reach the local demo server.";
  });
