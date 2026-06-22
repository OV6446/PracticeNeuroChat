(function (global) {
  "use strict";

  var API_BASE = "";
  var refreshing = null;

  function isPublicPage() {
    var path = window.location.pathname;
    return path === "/" || path === "/index.html" || path === "/register.html";
  }

  function redirectToLogin() {
    if (isPublicPage()) return;
    window.location.href = "/";
  }

  async function parseError(response) {
    try {
      var data = await response.json();
      if (data && data.detail) {
        if (typeof data.detail === "string") return data.detail;
        if (Array.isArray(data.detail) && data.detail[0]) {
          if (typeof data.detail[0] === "string") return data.detail[0];
          if (data.detail[0].msg) return data.detail[0].msg;
        }
      }
    } catch (e) {}
    return "Ошибка сервера (" + response.status + ")";
  }

  function isAuthPath(path) {
    return (
      path.startsWith("/auth/login") ||
      path.startsWith("/auth/register") ||
      path.startsWith("/auth/refresh") ||
      path.startsWith("/auth/logout") ||
      path.startsWith("/auth/me")
    );
  }

  function canAttemptRefresh(path, allowAuthRefresh) {
    if (isPublicPage()) return false;
    if (!allowAuthRefresh && isAuthPath(path)) return false;
    return true;
  }

  async function refreshSession() {
    if (!refreshing) {
      refreshing = fetch(API_BASE + "/auth/refresh", {
        method: "POST",
        credentials: "include",
      }).finally(function () {
        refreshing = null;
      });
    }
    var response = await refreshing;
    return response.ok;
  }

  async function fetchWithAuth(path, options, retried, allowAuthRefresh) {
    options = options || {};
    var response = await fetch(
      API_BASE + path,
      Object.assign({}, options, { credentials: "include" })
    );

    if (response.status !== 401 || retried || !canAttemptRefresh(path, allowAuthRefresh)) {
      return response;
    }

    var renewed = await refreshSession();
    if (!renewed) {
      redirectToLogin();
      throw new Error("Сессия истекла");
    }

    return fetchWithAuth(path, options, true, allowAuthRefresh);
  }

  async function request(path, options, retried) {
    options = options || {};
    var headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});

    var response = await fetchWithAuth(
      path,
      Object.assign({}, options, { headers: headers }),
      retried,
      false
    );

    if (response.status === 401) {
      throw new Error(await parseError(response));
    }

    if (!response.ok) {
      throw new Error(await parseError(response));
    }

    if (response.status === 204) return null;
    return response.json();
  }

  async function me() {
    var response = await fetchWithAuth("/auth/me", {}, false, true);
    if (response.ok) return response.json();
    throw new Error(await parseError(response));
  }

  global.NeuroAPI = {
    register: function (payload) {
      return request("/auth/register", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },

    login: function (payload) {
      return request("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: payload.email,
          password: payload.password,
          remember: !!payload.remember,
        }),
      });
    },

    logout: function () {
      return fetch(API_BASE + "/auth/logout", {
        method: "POST",
        credentials: "include",
      }).catch(function () {});
    },

    me: me,

    listChats: function () {
      return request("/chats");
    },

    createChat: function (title) {
      return request("/chats", {
        method: "POST",
        body: JSON.stringify({ title: title || "Новый чат" }),
      });
    },

    getChat: function (chatId) {
      return request("/chats/" + chatId);
    },

    updateChat: function (chatId, title) {
      return request("/chats/" + chatId, {
        method: "PATCH",
        body: JSON.stringify({ title: title }),
      });
    },

    deleteChat: function (chatId) {
      return request("/chats/" + chatId, { method: "DELETE" });
    },

    cancelMessage: function (chatId, messageId) {
      return request("/chats/" + chatId + "/messages/" + messageId, { method: "DELETE" });
    },

    sendMessage: function (chatId, content) {
      return request("/chats/" + chatId + "/messages", {
        method: "POST",
        body: JSON.stringify({ content: content }),
      });
    },

    sendMessageStream: function (chatId, content, callbacks) {
      callbacks = callbacks || {};
      var onToken = callbacks.onToken || function () {};
      var onDone = callbacks.onDone || function () {};
      var onError = callbacks.onError || function () {};
      var onAbort = callbacks.onAbort || function () {};
      var onUserMessage = callbacks.onUserMessage || function () {};
      var streamDead = false;

      var path = "/chats/" + chatId + "/messages/stream";
      var headers = { "Content-Type": "application/json" };

      function startStream(retried) {
        var fetchOptions = {
          method: "POST",
          headers: headers,
          body: JSON.stringify({ content: content }),
        };
        if (callbacks.signal) {
          fetchOptions.signal = callbacks.signal;
          callbacks.signal.addEventListener("abort", function () {
            streamDead = true;
          });
        }

        var reader = null;

        return fetchWithAuth(path, fetchOptions, retried, false).then(function (response) {
          if (response.status === 401) {
            throw new Error("Сессия истекла");
          }
          if (!response.ok) {
            return parseError(response).then(function (msg) {
              throw new Error(msg);
            });
          }

          reader = response.body.getReader();
          var decoder = new TextDecoder();
          var buffer = "";

          function processLine(line) {
            if (streamDead || !line.startsWith("data:")) return;
            var payload = line.slice(5).trim();
            if (!payload) return;

            var data;
            try {
              data = JSON.parse(payload);
            } catch (e) {
              return;
            }

            if (data.type === "user_message") onUserMessage(data);
            else if (data.type === "token") onToken(data.content);
            else if (data.type === "done") onDone(data);
            else if (data.type === "error") onError(data.detail || "Ошибка генерации");
          }

          function pump() {
            if (streamDead) {
              if (reader) reader.cancel().catch(function () {});
              return Promise.resolve();
            }
            return reader.read().then(function (result) {
              if (streamDead) {
                reader.cancel().catch(function () {});
                return;
              }
              if (result.done) {
                if (buffer) processLine(buffer);
                return;
              }

              buffer += decoder.decode(result.value, { stream: true });
              var parts = buffer.split("\n");
              buffer = parts.pop() || "";

              parts.forEach(processLine);
              return pump();
            });
          }

          return pump();
        }).catch(function (err) {
          streamDead = true;
          if (reader) reader.cancel().catch(function () {});
          if (err && err.name === "AbortError") {
            onAbort();
            return;
          }
          throw err;
        });
      }

      return startStream(false);
    },
  };
})(window);
