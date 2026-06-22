(function () {
  "use strict";

  var API = window.NeuroAPI;
  var MD = window.NeuroMarkdown;

  var sidebar      = document.getElementById("sidebar");
  var backdrop     = document.getElementById("backdrop");
  var menuBtn      = document.getElementById("menuBtn");
  var closeSidebar = document.getElementById("closeSidebarBtn");
  var newChatBtn   = document.getElementById("newChatBtn");
  var chatList     = document.getElementById("chatList");
  var themeBtn     = document.getElementById("themeBtn");
  var logoutBtn    = document.getElementById("logoutBtn");

  var messages     = document.getElementById("messages");
  var welcome      = document.getElementById("welcome");
  var inner        = document.getElementById("messagesInner");

  var form         = document.getElementById("composerForm");
  var input        = document.getElementById("input");
  var sendBtn      = document.getElementById("sendBtn");
  var stopBtn      = document.getElementById("stopBtn");

  var conversations = [];
  var activeId = null;
  var isResponding = false;
  var abortController = null;
  var wasAborted = false;

  function setUserUI(user) {
    var name = (user && user.username) || "Пользователь";
    document.getElementById("userName").textContent = name;
    document.getElementById("userAvatar").textContent = name.charAt(0).toUpperCase();
  }

  API.me()
    .then(function (user) {
      setUserUI(user);
      bootChat();
    })
    .catch(function () {
      window.location.replace("/");
    });

  function bootChat() {
  var savedTheme = localStorage.getItem("nc_theme");
  if (savedTheme) document.documentElement.setAttribute("data-theme", savedTheme);
  themeBtn.addEventListener("click", function () {
    var cur = document.documentElement.getAttribute("data-theme");
    var next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("nc_theme", next);
  });

  function openSidebar() { sidebar.classList.add("open"); backdrop.classList.add("show"); }
  function closeSidebarFn() { sidebar.classList.remove("open"); backdrop.classList.remove("show"); }
  menuBtn.addEventListener("click", openSidebar);
  closeSidebar.addEventListener("click", closeSidebarFn);
  backdrop.addEventListener("click", closeSidebarFn);

  logoutBtn.addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    sessionStorage.setItem("nc_logged_out", "1");
    API.logout().finally(function () {
      window.location.replace("/");
    });
  });

  function autoGrow() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 200) + "px";
    sendBtn.disabled = input.value.trim().length === 0 || isResponding;
  }

  function setRespondingUI(responding) {
    isResponding = responding;
    sendBtn.hidden = responding;
    stopBtn.hidden = !responding;
    autoGrow();
  }

  stopBtn.addEventListener("click", function () {
    if (abortController) abortController.abort();
  });

  function copyMessageText(text, btn) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(function () {
      btn.classList.add("copied");
      btn.setAttribute("aria-label", "Скопировано");
      setTimeout(function () {
        btn.classList.remove("copied");
        btn.setAttribute("aria-label", "Копировать");
      }, 1500);
    }).catch(function () {
      alert("Не удалось скопировать текст");
    });
  }

  function wireCopyButton(btn, getText) {
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      copyMessageText(getText(), btn);
    });
  }
  input.addEventListener("input", autoGrow);

  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  document.querySelectorAll(".suggestion").forEach(function (s) {
    s.addEventListener("click", function () {
      input.value = s.dataset.prompt;
      autoGrow();
      form.requestSubmit();
    });
  });

  function getActive() {
    return conversations.find(function (c) { return c.id === activeId; });
  }

  function mapMessage(msg) {
    return {
      role: msg.role === "assistant" ? "bot" : msg.role,
      text: msg.content,
    };
  }

  function renderChatList() {
    chatList.innerHTML = '<div class="chat-list-label">История</div>';
    conversations.forEach(function (c) {
      var item = document.createElement("div");
      item.className = "chat-item" + (c.id === activeId ? " active" : "");
      item.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>' +
        '<span class="title"></span>' +
        '<button class="del" aria-label="Удалить"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg></button>';
      item.querySelector(".title").textContent = c.title;
      item.addEventListener("click", function () {
        selectChat(c.id);
      });
      item.querySelector(".del").addEventListener("click", function (e) {
        e.stopPropagation();
        deleteChat(c.id);
      });
      chatList.appendChild(item);
    });
  }

  function renderMessages() {
    var conv = getActive();
    if (!conv || !conv.messages || conv.messages.length === 0) {
      welcome.hidden = false;
      inner.hidden = true;
      inner.innerHTML = "";
      return;
    }
    welcome.hidden = true;
    inner.hidden = false;
    inner.innerHTML = "";
    conv.messages.forEach(function (m) { appendMessageEl(m.role, m.text); });
    scrollBottom();
  }

  function shouldRenderMarkdown(role) {
    return role === "bot";
  }

  function setMessageContent(textEl, text, role) {
    MD.setContent(textEl, text, { markdown: shouldRenderMarkdown(role) });
  }

  function appendMessageEl(role, text) {
    var el = document.createElement("div");
    el.className = "msg " + role;
    var isUser = role === "user";
    var avatarText = isUser
      ? (document.getElementById("userAvatar").textContent || "U")
      : "N";
    el.innerHTML =
      '<div class="msg-avatar">' + avatarText + '</div>' +
      '<div class="msg-body">' +
        '<div class="msg-head">' +
          '<div class="msg-role">' + (isUser ? "Вы" : "NeuroChat") + '</div>' +
          '<button type="button" class="msg-copy" aria-label="Копировать">' +
            '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
              '<rect x="9" y="9" width="13" height="13" rx="2"/>' +
              '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' +
            '</svg>' +
          '</button>' +
        '</div>' +
        '<div class="msg-text"></div>' +
      '</div>';
    var textEl = el.querySelector(".msg-text");
    setMessageContent(textEl, text, role);
    wireCopyButton(el.querySelector(".msg-copy"), function () {
      return MD.getPlainText(textEl);
    });
    inner.appendChild(el);
    return { el: el, textEl: textEl };
  }

  function appendBotMessageStreaming() {
    welcome.hidden = true;
    inner.hidden = false;
    var result = appendMessageEl("bot", "");
    scrollBottom(true);
    return result;
  }

  function scrollBottom(instant) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (instant) messages.style.scrollBehavior = "auto";
        var last = inner.lastElementChild;
        if (last) {
          last.scrollIntoView({ block: "end", behavior: instant ? "instant" : "smooth" });
        } else {
          messages.scrollTop = messages.scrollHeight;
        }
        if (instant) {
          requestAnimationFrame(function () {
            messages.style.scrollBehavior = "";
          });
        }
      });
    });
  }

  function appendTyping() {
    var result = appendMessageEl("bot", "");
    result.textEl.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
    scrollBottom();
    return result;
  }

  function selectChat(chatId) {
    activeId = chatId;
    renderChatList();
    closeSidebarFn();

    API.getChat(chatId)
      .then(function (chat) {
        var conv = getActive();
        if (!conv) return;
        conv.title = chat.title;
        conv.messages = (chat.messages || []).map(mapMessage);
        renderChatList();
        renderMessages();
      })
      .catch(function (err) {
        alert(err.message || "Не удалось загрузить чат");
      });
  }

  function newConversation() {
    API.createChat("Новый чат")
      .then(function (chat) {
        conversations.unshift({ id: chat.id, title: chat.title, messages: [] });
        activeId = chat.id;
        renderChatList();
        renderMessages();
        closeSidebarFn();
        input.focus();
      })
      .catch(function (err) {
        alert(err.message || "Не удалось создать чат");
      });
  }

  function deleteChat(chatId) {
    API.deleteChat(chatId)
      .then(function () {
        conversations = conversations.filter(function (x) { return x.id !== chatId; });
        if (activeId === chatId) {
          activeId = conversations[0] ? conversations[0].id : null;
          if (activeId) {
            selectChat(activeId);
          } else {
            renderChatList();
            renderMessages();
          }
        } else {
          renderChatList();
        }
      })
      .catch(function (err) {
        alert(err.message || "Не удалось удалить чат");
      });
  }

  function loadChats() {
    return API.listChats()
      .then(function (chats) {
        conversations = chats.map(function (c) {
          return { id: c.id, title: c.title, messages: [] };
        });
        if (conversations.length > 0) {
          activeId = conversations[0].id;
          return API.getChat(activeId).then(function (chat) {
            conversations[0].messages = (chat.messages || []).map(mapMessage);
          });
        }
      })
      .then(function () {
        renderChatList();
        renderMessages();
      })
      .catch(function (err) {
        alert(err.message || "Не удалось загрузить чаты");
      });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text || isResponding) return;

    function sendToChat(chatId) {
      var conv = getActive();
      if (!conv) return;

      conv.messages.push({ role: "user", text: text });
      var titleWasAuto = conv.title === "Новый чат";
      if (titleWasAuto) {
        conv.title = text.slice(0, 40) + (text.length > 40 ? "…" : "");
        renderChatList();
      }
      welcome.hidden = true;
      inner.hidden = false;
      var userMsg = appendMessageEl("user", text);

      input.value = "";
      autoGrow();
      scrollBottom(true);

      isResponding = true;
      wasAborted = false;
      abortController = new AbortController();
      setRespondingUI(true);
      var botMsg = appendBotMessageStreaming();
      var botTextEl = botMsg.textEl;
      var copyBtn = botMsg.el.querySelector(".msg-copy");
      copyBtn.style.visibility = "hidden";
      botTextEl.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
      scrollBottom(true);
      var streamedText = "";
      var gotFirstToken = false;
      var messageFormatted = false;
      var renderTimer = null;
      var currentUserMessageId = null;

      function cleanupAbortedTurn() {
        if (renderTimer) {
          clearTimeout(renderTimer);
          renderTimer = null;
        }
        wasAborted = true;
        messageFormatted = true;
        conv.messages.pop();
        userMsg.el.remove();
        botMsg.el.remove();
        if (titleWasAuto) {
          conv.title = "Новый чат";
          renderChatList();
        }
        if (currentUserMessageId) {
          API.cancelMessage(chatId, currentUserMessageId).catch(function () {});
        }
        if (!conv.messages.length) {
          welcome.hidden = false;
          inner.hidden = true;
        }
      }

      function finishBotMessage(text) {
        if (wasAborted) return;
        if (renderTimer) {
          clearTimeout(renderTimer);
          renderTimer = null;
        }
        messageFormatted = true;
        setMessageContent(botTextEl, text, "bot");
        copyBtn.style.visibility = "";
      }

      function scheduleStreamRender() {
        if (renderTimer) clearTimeout(renderTimer);
        renderTimer = setTimeout(function () {
          renderTimer = null;
          if (messageFormatted || wasAborted || !streamedText) return;
          botTextEl.dataset.raw = streamedText;
          botTextEl.innerHTML = MD.render(streamedText, { streaming: true });
          MD.wireCodeCopyButtons(botTextEl);
          scrollBottom(true);
        }, 80);
      }

      API.sendMessageStream(chatId, text, {
        signal: abortController.signal,
        onUserMessage: function (data) {
          if (wasAborted) return;
          if (data.message && data.message.id) {
            currentUserMessageId = data.message.id;
          }
        },
        onToken: function (token) {
          if (wasAborted) return;
          if (!gotFirstToken) {
            gotFirstToken = true;
            botTextEl.textContent = "";
          }
          streamedText += token;
          scheduleStreamRender();
        },
        onDone: function (data) {
          if (wasAborted) return;
          var answer = (data.assistant_message && data.assistant_message.content) || streamedText;
          conv.messages.push({ role: "bot", text: answer });
          finishBotMessage(answer);
          if (data.chat_title) {
            conv.title = data.chat_title;
            renderChatList();
          }
          scrollBottom(true);
        },
        onError: function (detail) {
          if (wasAborted) return;
          var msg = detail || "Не удалось получить ответ. Проверьте, что LM Studio запущен.";
          conv.messages.push({ role: "bot", text: msg });
          finishBotMessage(msg);
        },
        onAbort: function () {
          cleanupAbortedTurn();
        },
      })
        .catch(function (err) {
          if (wasAborted || (err && err.name === "AbortError")) return;
          var msg = err.message || "Не удалось получить ответ. Проверьте, что LM Studio запущен.";
          conv.messages.push({ role: "bot", text: msg });
          finishBotMessage(msg);
        })
        .finally(function () {
          if (!messageFormatted && streamedText && !wasAborted) {
            conv.messages.push({ role: "bot", text: streamedText });
            finishBotMessage(streamedText);
          }
          abortController = null;
          setRespondingUI(false);
          input.focus();
        });
    }

    if (!getActive()) {
      API.createChat("Новый чат")
        .then(function (chat) {
          conversations.unshift({ id: chat.id, title: chat.title, messages: [] });
          activeId = chat.id;
          renderChatList();
          sendToChat(chat.id);
        })
        .catch(function (err) {
          alert(err.message || "Не удалось создать чат");
        });
      return;
    }

    sendToChat(getActive().id);
  });

  newChatBtn.addEventListener("click", newConversation);
  loadChats();
  autoGrow();
  }
})();
