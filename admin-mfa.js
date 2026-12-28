/* JEVEXA Admin MFA — Supabase native TOTP enrolment, login challenge,
 * and one-time recovery codes. Loaded only by /admin. Secrets and
 * recovery codes are shown once in-session, never stored or logged.
 * Enforcement stays log-only server-side until the owner enrols,
 * verifies, and explicitly enables JEVEXA_ADMIN_REQUIRE_AAL2=enforce. */
(function () {
  "use strict";

  var PANEL_ID = "adminMfaPanel";
  var OVERLAY_ID = "adminMfaChallengeOverlay";

  function el(tag, text, css) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    if (css) node.style.cssText = css;
    return node;
  }
  var CSS = {
    btn: "padding:10px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(139,92,246,.18);color:#f8fafc;cursor:pointer;font:inherit",
    btnGhost: "padding:10px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:transparent;color:#adb9cb;cursor:pointer;font:inherit",
    input: "width:100%;padding:12px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.04);color:#f8fafc;font:inherit;letter-spacing:2px;text-align:center",
    note: "color:#adb9cb;font-size:13px;line-height:1.6",
    err: "color:#fca5a5;font-size:13px;line-height:1.5;min-height:18px",
    ok: "color:#86efac;font-size:13px;line-height:1.5"
  };

  function accessToken(session) {
    return session && session.access_token ? session.access_token : null;
  }

  async function api(session, path, options) {
    var token = accessToken(session);
    var res = await fetch(path, Object.assign({}, options || {}, {
      headers: Object.assign({ Authorization: "Bearer " + token },
        (options && options.headers) || {})
    }));
    var data = await res.json().catch(function () { return {}; });
    return { res: res, data: data };
  }

  async function verifiedTotpFactor(client) {
    var listed = await client.auth.mfa.listFactors();
    if (listed.error) throw listed.error;
    var totp = (listed.data && listed.data.totp) || [];
    return totp.find(function (f) { return f.status === "verified"; }) || null;
  }

  async function challengeAndVerify(client, factorId, code) {
    var challenge = await client.auth.mfa.challenge({ factorId: factorId });
    if (challenge.error) throw challenge.error;
    var verified = await client.auth.mfa.verify({
      factorId: factorId, challengeId: challenge.data.id, code: code
    });
    if (verified.error) throw verified.error;
    return verified.data;
  }

  function removeOverlay() {
    var old = document.getElementById(OVERLAY_ID);
    if (old) old.remove();
  }

  /* Login gate: if a verified factor exists and the session is aal1,
   * require the authenticator code (or a one-time recovery code, which
   * removes the lost factor and forces re-enrolment) before the
   * dashboard is shown. No factor -> session passes unchanged. */
  function gate(client, session) {
    return new Promise(function (resolve) {
      (async function () {
        try {
          if (!client || !session) return resolve(session);
          var aal = await client.auth.mfa.getAuthenticatorAssuranceLevel();
          var current = aal.data && aal.data.currentLevel;
          var next = aal.data && aal.data.nextLevel;
          if (aal.error || current === "aal2" || next !== "aal2") return resolve(session);
          var factor = await verifiedTotpFactor(client);
          if (!factor) return resolve(session);

          removeOverlay();
          var overlay = el("div", null,
            "position:fixed;inset:0;z-index:9999;background:rgba(5,7,13,.96);display:flex;align-items:center;justify-content:center;padding:20px");
          overlay.id = OVERLAY_ID;
          var card = el("div", null,
            "max-width:420px;width:100%;background:#0d1220;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:28px");
          card.appendChild(el("h2", "Authenticator verification",
            "margin:0 0 8px;font-size:20px;color:#f8fafc"));
          card.appendChild(el("p",
            "Enter the 6-digit code from your authenticator app to continue to the Admin Control Center.", CSS.note));
          var codeInput = el("input", null, CSS.input);
          codeInput.setAttribute("inputmode", "numeric");
          codeInput.setAttribute("autocomplete", "one-time-code");
          codeInput.setAttribute("maxlength", "6");
          codeInput.setAttribute("placeholder", "6-digit code");
          codeInput.setAttribute("aria-label", "Authenticator code");
          var errorBox = el("p", "", CSS.err);
          errorBox.setAttribute("role", "alert");
          var verifyBtn = el("button", "Verify and continue", CSS.btn + ";width:100%;margin-top:10px");
          verifyBtn.type = "button";
          var recoveryToggle = el("button", "Use a recovery code instead",
            CSS.btnGhost + ";width:100%;margin-top:10px");
          recoveryToggle.type = "button";
          var cancelBtn = el("button", "Sign out", CSS.btnGhost + ";width:100%;margin-top:10px");
          cancelBtn.type = "button";
          card.append(codeInput, errorBox, verifyBtn, recoveryToggle, cancelBtn);
          overlay.appendChild(card);
          document.body.appendChild(overlay);
          codeInput.focus();

          var mode = "totp";
          recoveryToggle.addEventListener("click", function () {
            mode = mode === "totp" ? "recovery" : "totp";
            codeInput.value = "";
            codeInput.setAttribute("maxlength", mode === "totp" ? "6" : "32");
            codeInput.setAttribute("placeholder",
              mode === "totp" ? "6-digit code" : "XXXX-XXXX-XXXX-XXXX-XXXX");
            codeInput.setAttribute("inputmode", mode === "totp" ? "numeric" : "text");
            verifyBtn.textContent = mode === "totp" ? "Verify and continue" : "Use recovery code";
            recoveryToggle.textContent = mode === "totp"
              ? "Use a recovery code instead" : "Use authenticator code instead";
            errorBox.textContent = mode === "recovery"
              ? "A recovery code works once, removes the lost authenticator, and you must enrol again."
              : "";
            codeInput.focus();
          });

          cancelBtn.addEventListener("click", async function () {
            removeOverlay();
            try { await client.auth.signOut(); } catch (_) { /* reload anyway */ }
            location.reload();
          });

          verifyBtn.addEventListener("click", async function () {
            var code = codeInput.value.trim();
            if (!code) { errorBox.textContent = "Enter your code first."; return; }
            verifyBtn.disabled = true;
            verifyBtn.textContent = "Verifying…";
            errorBox.textContent = "";
            try {
              if (mode === "totp") {
                if (!/^\d{6}$/.test(code)) throw new Error("invalid");
                await challengeAndVerify(client, factor.id, code);
                var fresh = await client.auth.getSession();
                removeOverlay();
                resolve((fresh.data && fresh.data.session) || session);
              } else {
                var out = await api(session, "/api/admin/mfa/recovery", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ code: code })
                });
                if (!out.res.ok || !out.data.ok) throw new Error("invalid");
                removeOverlay();
                resolve(session); // factor removed; panel forces re-enrolment
              }
            } catch (_) {
              errorBox.textContent = "That code is not valid or has expired. Try again.";
              verifyBtn.disabled = false;
              verifyBtn.textContent = mode === "totp" ? "Verify and continue" : "Use recovery code";
              codeInput.select();
            }
          });
          codeInput.addEventListener("keydown", function (event) {
            if (event.key === "Enter") verifyBtn.click();
          });
        } catch (_) {
          resolve(session); // never lock the owner out on a client error
        }
      })();
    });
  }

  function showRecoveryCodes(container, codes) {
    container.innerHTML = "";
    container.appendChild(el("p",
      "Save these recovery codes now. Each works once. They will not be shown again. Store them offline, not in screenshots or chat.", CSS.note));
    var list = el("div", null,
      "display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0;font-family:monospace;font-size:14px");
    codes.forEach(function (code) {
      list.appendChild(el("span", code,
        "padding:8px;border:1px solid rgba(255,255,255,.12);border-radius:8px;text-align:center"));
    });
    container.appendChild(list);
    var copyBtn = el("button", "Copy all codes", CSS.btn);
    copyBtn.type = "button";
    copyBtn.addEventListener("click", async function () {
      try {
        await navigator.clipboard.writeText(codes.join("\n"));
        copyBtn.textContent = "Copied — save them safely";
      } catch (_) { copyBtn.textContent = "Copy failed — write them down"; }
    });
    container.appendChild(copyBtn);
  }

  async function renderPanel(client, session) {
    var dashboard = document.getElementById("dashboard");
    if (!dashboard || !client || !session) return;
    var panel = document.getElementById(PANEL_ID);
    if (!panel) {
      panel = el("div", null, null);
      panel.id = PANEL_ID;
      panel.className = "panel";
      var anchor = dashboard.querySelector(".status-bar");
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(panel, anchor.nextSibling);
      else dashboard.appendChild(panel);
    }
    panel.innerHTML = "";
    var head = el("div", null, null); head.className = "panel-head";
    var titleWrap = el("div");
    titleWrap.appendChild(el("h2", "Admin MFA (Authenticator)"));
    var sub = el("span", "TOTP two-factor protection for the admin account", null);
    sub.className = "panel-sub";
    titleWrap.appendChild(sub);
    head.appendChild(titleWrap);
    panel.appendChild(head);
    var body = el("div", null, "padding:4px 0 8px");
    panel.appendChild(body);
    body.appendChild(el("p", "Checking MFA status…", CSS.note));

    var factor = null, aal = null, status = null;
    try {
      factor = await verifiedTotpFactor(client);
      var aalOut = await client.auth.mfa.getAuthenticatorAssuranceLevel();
      aal = aalOut.data && aalOut.data.currentLevel;
      var out = await api(session, "/api/admin/mfa/status");
      if (out.res.ok && out.data.ok) status = out.data;
    } catch (_) { /* status text below stays honest */ }

    body.innerHTML = "";
    var remaining = status && Number.isInteger(status.recoveryRemaining)
      ? status.recoveryRemaining : null;
    body.appendChild(el("p",
      factor
        ? "Authenticator enrolled. Session level: " + (aal || "unknown") +
          ". Recovery codes remaining: " + (remaining === null ? "unknown" : remaining) +
          ". Enforcement: " + ((status && status.enforcement) || "log") + "."
        : "No authenticator enrolled yet. Enrol now, verify one code, save recovery codes — enforcement stays log-only until you confirm and Flexa enables it.",
      CSS.note));
    var actionBox = el("div", null, "margin-top:12px;display:flex;gap:10px;flex-wrap:wrap");
    var workBox = el("div", null, "margin-top:12px");
    body.append(actionBox, workBox);

    function refresh() {
      client.auth.getSession().then(function (fresh) {
        renderPanel(client, (fresh.data && fresh.data.session) || session);
      });
    }

    async function generateRecoveryCodes() {
      workBox.innerHTML = "";
      workBox.appendChild(el("p", "Generating recovery codes…", CSS.note));
      var fresh = await client.auth.getSession();
      var liveSession = (fresh.data && fresh.data.session) || session;
      var out = await api(liveSession, "/api/admin/mfa/recovery-codes", { method: "POST" });
      workBox.innerHTML = "";
      if (!out.res.ok || !out.data.ok || !Array.isArray(out.data.codes)) {
        workBox.appendChild(el("p",
          (out.data && out.data.error) || "Recovery codes could not be generated. Verify your authenticator first, then retry.", CSS.err));
        return;
      }
      showRecoveryCodes(workBox, out.data.codes);
    }

    async function startEnrol(replacingFactor) {
      workBox.innerHTML = "";
      workBox.appendChild(el("p", "Preparing enrolment…", CSS.note));
      try {
        var listed = await client.auth.mfa.listFactors();
        var all = (listed.data && listed.data.all) || [];
        for (var i = 0; i < all.length; i++) {
          if (all[i].factor_type === "totp" && all[i].status !== "verified") {
            await client.auth.mfa.unenroll({ factorId: all[i].id }).catch(function () {});
          }
        }
        var enrolled = await client.auth.mfa.enroll({
          factorType: "totp", friendlyName: "JEVEXA Admin"
        });
        if (enrolled.error) throw enrolled.error;
        var factorId = enrolled.data.id;
        workBox.innerHTML = "";
        workBox.appendChild(el("p",
          "1. Scan this QR code with your authenticator app (Google Authenticator, Microsoft Authenticator, Authy, etc.).", CSS.note));
        var qr = document.createElement("img");
        qr.alt = "MFA enrolment QR code";
        qr.width = 200; qr.height = 200;
        qr.style.cssText = "background:#fff;padding:10px;border-radius:12px;margin:12px 0";
        qr.src = enrolled.data.totp.qr_code;
        workBox.appendChild(qr);
        workBox.appendChild(el("p",
          "Cannot scan? Enter this setup key manually, then delete it from anywhere you pasted it:", CSS.note));
        var secretBox = el("p", enrolled.data.totp.secret,
          "font-family:monospace;word-break:break-all;padding:10px;border:1px solid rgba(255,255,255,.12);border-radius:8px");
        workBox.appendChild(secretBox);
        workBox.appendChild(el("p", "2. Enter the 6-digit code from the app to finish enrolment:", CSS.note));
        var codeInput = el("input", null, CSS.input + ";max-width:260px");
        codeInput.setAttribute("inputmode", "numeric");
        codeInput.setAttribute("autocomplete", "one-time-code");
        codeInput.setAttribute("maxlength", "6");
        codeInput.setAttribute("placeholder", "6-digit code");
        var errorBox = el("p", "", CSS.err);
        var verifyBtn = el("button", "Verify and finish enrolment", CSS.btn + ";margin-top:10px");
        verifyBtn.type = "button";
        workBox.append(codeInput, errorBox, verifyBtn);
        codeInput.focus();
        verifyBtn.addEventListener("click", async function () {
          var code = codeInput.value.trim();
          if (!/^\d{6}$/.test(code)) {
            errorBox.textContent = "Enter the 6-digit code from your authenticator app.";
            return;
          }
          verifyBtn.disabled = true;
          verifyBtn.textContent = "Verifying…";
          try {
            await challengeAndVerify(client, factorId, code);
            if (replacingFactor && replacingFactor.id !== factorId) {
              await client.auth.mfa.unenroll({ factorId: replacingFactor.id }).catch(function () {});
            }
            workBox.innerHTML = "";
            workBox.appendChild(el("p",
              "Authenticator verified. Now generate and save your recovery codes.", CSS.ok));
            await generateRecoveryCodes();
            var doneBtn = el("button", "Done — refresh MFA status", CSS.btnGhost + ";margin-top:12px");
            doneBtn.type = "button";
            doneBtn.addEventListener("click", refresh);
            workBox.appendChild(doneBtn);
          } catch (_) {
            errorBox.textContent = "That code is not valid or has expired. Wait for a fresh code and try again.";
            verifyBtn.disabled = false;
            verifyBtn.textContent = "Verify and finish enrolment";
          }
        });
      } catch (_) {
        workBox.innerHTML = "";
        workBox.appendChild(el("p",
          "Enrolment could not be started. Check your connection and try again.", CSS.err));
      }
    }

    var enrolBtn = el("button", factor ? "Re-enrol authenticator" : "Enrol authenticator app", CSS.btn);
    enrolBtn.type = "button";
    enrolBtn.addEventListener("click", function () {
      if (factor && aal !== "aal2") {
        workBox.innerHTML = "";
        workBox.appendChild(el("p",
          "For safety, re-enrolment needs a verified session. Sign out, sign in completing the authenticator step, then re-enrol. Lost your phone? Sign out and use a recovery code at the verification step.", CSS.err));
        return;
      }
      startEnrol(factor);
    });
    actionBox.appendChild(enrolBtn);

    if (factor) {
      var recoveryBtn = el("button", "Generate new recovery codes", CSS.btnGhost);
      recoveryBtn.type = "button";
      recoveryBtn.addEventListener("click", function () {
        if (aal !== "aal2") {
          workBox.innerHTML = "";
          workBox.appendChild(el("p",
            "Verify your authenticator first (sign out and sign in completing the code step), then generate recovery codes.", CSS.err));
          return;
        }
        generateRecoveryCodes();
      });
      actionBox.appendChild(recoveryBtn);
    }
  }

  window.JevexaAdminMfa = { gate: gate, renderPanel: renderPanel };
})();
