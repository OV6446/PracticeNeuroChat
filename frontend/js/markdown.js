(function (global) {
  "use strict";

  var CODE_FENCE_RE = /```[^\n]*\n[\s\S]*?```/g;
  var INCOMPLETE_FENCE_RE = /```[^\n]*(\n[\s\S]*)?$/;

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatInline(text) {
    var safe = escapeHtml(text);
    safe = safe.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    safe = safe.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
    return safe;
  }

  function renderInlineMarkdown(text) {
    var lines = text.replace(/\r\n/g, "\n").split("\n");
    var html = [];
    var inList = false;
    var listType = null;
    var paragraph = [];

    function closeList() {
      if (inList) {
        html.push(listType === "ol" ? "</ol>" : "</ul>");
        inList = false;
        listType = null;
      }
    }

    function flushParagraph() {
      if (!paragraph.length) return;
      closeList();
      html.push("<p>" + formatInline(paragraph.join(" ")) + "</p>");
      paragraph = [];
    }

    lines.forEach(function (line) {
      var trimmed = line.trim();

      if (!trimmed) {
        flushParagraph();
        return;
      }

      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flushParagraph();
        html.push("<hr>");
        return;
      }

      var h3 = trimmed.match(/^###\s+(.+)$/);
      if (h3) {
        flushParagraph();
        html.push("<h3>" + formatInline(h3[1]) + "</h3>");
        return;
      }

      var h2 = trimmed.match(/^##\s+(.+)$/);
      if (h2) {
        flushParagraph();
        html.push("<h2>" + formatInline(h2[1]) + "</h2>");
        return;
      }

      var ul = trimmed.match(/^[-*]\s+(.+)$/);
      if (ul) {
        flushParagraph();
        if (!inList || listType !== "ul") {
          closeList();
          html.push("<ul>");
          inList = true;
          listType = "ul";
        }
        html.push("<li>" + formatInline(ul[1]) + "</li>");
        return;
      }

      var ol = trimmed.match(/^\d+\.\s+(.+)$/);
      if (ol) {
        flushParagraph();
        if (!inList || listType !== "ol") {
          closeList();
          html.push("<ol>");
          inList = true;
          listType = "ol";
        }
        html.push("<li>" + formatInline(ol[1]) + "</li>");
        return;
      }

      paragraph.push(trimmed);
    });

    flushParagraph();
    closeList();
    return html.join("");
  }

  function renderCodeBlock(lang, code) {
    var label = lang || "code";
    return (
      '<div class="code-block">' +
        '<div class="code-block-head">' +
          '<span class="code-lang">' + escapeHtml(label) + "</span>" +
          '<button type="button" class="code-copy" aria-label="Копировать код">Копировать</button>' +
        "</div>" +
        "<pre><code>" + escapeHtml(code.replace(/\n$/, "")) + "</code></pre>" +
      "</div>"
    );
  }

  function renderCompleteCodeBlocks(text) {
    var html = [];
    var regex = /```(\w*)\s*\n([\s\S]*?)```/g;
    var lastIndex = 0;
    var match;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        html.push(renderInlineMarkdown(text.slice(lastIndex, match.index)));
      }
      html.push(renderCodeBlock(match[1], match[2]));
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
      html.push(renderInlineMarkdown(text.slice(lastIndex)));
    }

    return html.join("");
  }

  function renderStreaming(text) {
    if (!text) return "";

    var html = [];
    var lastIndex = 0;
    var match;
    var regex = new RegExp(CODE_FENCE_RE.source, "g");

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        html.push(renderInlineMarkdown(text.slice(lastIndex, match.index)));
      }

      var fence = match[0].match(/```(\w*)\s*\n([\s\S]*?)```/);
      if (fence) {
        html.push(renderCodeBlock(fence[1], fence[2]));
      }
      lastIndex = regex.lastIndex;
    }

    var tail = text.slice(lastIndex);
    var incomplete = tail.match(INCOMPLETE_FENCE_RE);
    if (incomplete) {
      var beforeFence = tail.slice(0, incomplete.index);
      if (beforeFence) html.push(renderInlineMarkdown(beforeFence));

      var openFence = incomplete[0].match(/```(\w*)\s*\n?([\s\S]*)$/);
      if (openFence) {
        var partialCode = openFence[2] || "";
        html.push(
          '<div class="code-block code-block--streaming">' +
            '<div class="code-block-head"><span class="code-lang">' +
              escapeHtml(openFence[1] || "code") +
            '</span><span class="code-streaming">печатает…</span></div>' +
            "<pre><code>" + escapeHtml(partialCode) + "</code></pre></div>"
        );
      }
    } else if (tail) {
      html.push(renderInlineMarkdown(tail));
    }

    return html.join("");
  }

  function render(text, options) {
    options = options || {};
    if (!text) return "";
    if (options.streaming) return renderStreaming(text);
    return renderCompleteCodeBlocks(text);
  }

  function wireCodeCopyButtons(container) {
    if (!container) return;
    container.querySelectorAll(".code-copy").forEach(function (btn) {
      if (btn.dataset.wired) return;
      btn.dataset.wired = "1";
      btn.addEventListener("click", function (e) {
        e.stopPropagation();
        var code = btn.closest(".code-block").querySelector("code");
        if (!code) return;
        navigator.clipboard.writeText(code.textContent).then(function () {
          var original = btn.textContent;
          btn.textContent = "Скопировано";
          btn.classList.add("copied");
          setTimeout(function () {
            btn.textContent = original;
            btn.classList.remove("copied");
          }, 1500);
        });
      });
    });
  }

  function setContent(element, text, options) {
    options = options || {};
    var value = text || "";
    element.dataset.raw = value;

    if (options.markdown && value) {
      element.innerHTML = render(value, { streaming: !!options.streaming });
      wireCodeCopyButtons(element);
    } else {
      element.textContent = value;
    }
  }

  function getPlainText(element) {
    return element.dataset.raw || element.textContent || "";
  }

  global.NeuroMarkdown = {
    render: render,
    setContent: setContent,
    getPlainText: getPlainText,
    wireCodeCopyButtons: wireCodeCopyButtons,
  };
})(window);
