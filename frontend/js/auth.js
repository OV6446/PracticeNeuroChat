(function () {
  "use strict";

  var API = window.NeuroAPI;

  document.querySelectorAll(".toggle-pass").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var input = document.getElementById(btn.dataset.target);
      if (!input) return;
      input.type = input.type === "password" ? "text" : "password";
    });
  });

  var msgEl = document.getElementById("formMessage");
  function showMessage(text, type) {
    if (!msgEl) return;
    msgEl.textContent = text;
    msgEl.className = "form-message show " + (type || "error");
  }
  function clearMessage() {
    if (msgEl) msgEl.className = "form-message";
  }

  function isEmail(v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  }

  function passwordByteLength(password) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(password).length;
    }
    return password.length;
  }

  function isStrongPassword(password) {
    if (password.length < 8 || password.length > 128) return false;
    if (passwordByteLength(password) > 72) return false;
    if (!/[a-zа-яё]/.test(password) || !/[A-ZА-ЯЁ]/.test(password)) return false;
    if (!/\d/.test(password)) return false;
    return true;
  }

  if (window.__ncAuthBootstrapped) return;
  window.__ncAuthBootstrapped = true;

  function showAlreadyLoggedIn(user) {
    showMessage("Вы уже вошли как " + user.username + ".", "success");
    var foot = document.querySelector(".auth-foot");
    if (foot) {
      foot.innerHTML =
        'Продолжить в <a href="/chat.html" id="continueChatLink">чат</a> или ' +
        '<a href="#" id="switchAccountLink">войти в другой аккаунт</a>';
      var chatLink = document.getElementById("continueChatLink");
      if (chatLink) {
        chatLink.addEventListener("click", function () {
          sessionStorage.removeItem("nc_logged_out");
        });
      }
      var link = document.getElementById("switchAccountLink");
      if (link) {
        link.addEventListener("click", function (e) {
          e.preventDefault();
          sessionStorage.setItem("nc_logged_out", "1");
          API.logout().finally(function () {
            window.location.reload();
          });
        });
      }
    }
  }

  var pendingLogout = sessionStorage.getItem("nc_logged_out");
  var hasAuthForm = document.getElementById("loginForm") || document.getElementById("registerForm");

  if (pendingLogout) {
    sessionStorage.removeItem("nc_logged_out");
    API.logout();
  } else if (hasAuthForm) {
    API.me().then(showAlreadyLoggedIn).catch(function () {});
  }

  var pass = document.getElementById("password");
  var bar = document.getElementById("strengthBar");
  if (pass && bar) {
    pass.addEventListener("input", function () {
      var v = pass.value;
      var score = 0;
      if (v.length >= 8) score++;
      if (/[A-ZА-ЯЁ]/.test(v) && /[a-zа-яё]/.test(v)) score++;
      if (/\d/.test(v)) score++;
      var pct = [0, 33, 66, 100][score];
      var color = ["", "#ef4565", "#f5a623", "#2bd576"][score];
      bar.style.width = pct + "%";
      bar.style.background = color;
    });
  }

  function setLoading(btn, on, label) {
    if (!btn) return;
    btn.disabled = on;
    if (on) {
      btn.dataset.label = btn.textContent;
      btn.textContent = label || "Подождите…";
    } else if (btn.dataset.label) {
      btn.textContent = btn.dataset.label;
    }
  }

  function handleAuthSuccess() {
    sessionStorage.removeItem("nc_logged_out");
    window.location.href = "/chat.html";
  }

  var loginForm = document.getElementById("loginForm");
  if (loginForm) {
    loginForm.addEventListener("submit", function (e) {
      e.preventDefault();
      clearMessage();

      var email = document.getElementById("email").value.trim().toLowerCase();
      var password = document.getElementById("password").value;
      var remember = document.getElementById("remember").checked;

      if (!email) return showMessage("Введите email.");
      if (!isEmail(email)) return showMessage("Введите корректный email.");
      if (!password) return showMessage("Введите пароль.");
      if (password.length > 128) return showMessage("Пароль не должен превышать 128 символов.");

      var btn = document.getElementById("submitBtn");
      setLoading(btn, true, "Входим…");

      API.login({ email: email, password: password, remember: remember })
        .then(handleAuthSuccess)
        .catch(function (err) {
          setLoading(btn, false);
          showMessage(err.message || "Неверный email или пароль.");
        });
    });
  }

  var registerForm = document.getElementById("registerForm");
  if (registerForm) {
    registerForm.addEventListener("submit", function (e) {
      e.preventDefault();
      clearMessage();

      var name = document.getElementById("name").value.trim().toLowerCase();
      var email = document.getElementById("email").value.trim().toLowerCase();
      var password = document.getElementById("password").value;
      var password2 = document.getElementById("password2").value;
      var agree = document.getElementById("agree").checked;

      if (name.length < 3) return showMessage("Имя пользователя — минимум 3 символа.");
      if (name.length > 100) return showMessage("Имя пользователя — максимум 100 символов.");
      if (!isEmail(email)) return showMessage("Введите корректный email.");
      if (!isStrongPassword(password)) {
        return showMessage("Пароль: 8–128 символов, заглавные и строчные буквы, цифра, не более 72 байт.");
      }
      if (password !== password2) return showMessage("Пароли не совпадают.");
      if (!agree) return showMessage("Нужно принять условия.");

      var btn = document.getElementById("submitBtn");
      setLoading(btn, true, "Создаём…");

      API.register({ username: name, email: email, password: password })
        .then(handleAuthSuccess)
        .catch(function (err) {
          setLoading(btn, false);
          showMessage(err.message || "Не удалось зарегистрироваться.");
        });
    });
  }
})();
