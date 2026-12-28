/* JEVEXA Admin MFA — Supabase native TOTP enrolment, login challenge,
 * and one-time recovery codes. Loaded only by /admin. Secrets and
 * recovery codes are shown once in-session, never stored or logged.
 * Enforcement stays log-only server-side until the owner enrols,
 * verifies, and explicitly enables JEVEXA_ADMIN_REQUIRE_AAL2=enforce.
 *
 * Enrolment-fix round (2026-12-28): specific safe error reporting
 * (MFA disabled / session expired / invalid-expired-reused code /
 * rate limited / network), Enter submits, duplicate-request guards,
 * unverified factors are preserved until a new enrolment is verified,
 * success only after server verify + post-verify listFactors confirms
 * a verified factor, and recovery-generation failure is separated
 * from enrolment success with its own retry. Only a sanitized error
 * code/kind is ever logged — never a secret, OTP, QR, or recovery code. */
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

  /* ---- Safe, specific error mapping ----------------------------------
   * Supabase Auth errors carry a machine `code` (e.g.
   * mfa_verification_failed) and an HTTP `status`. We surface a plain
   * cause + next step to the admin, and log only the sanitized code.
   * The raw message is used solely for classification and is never
   * logged or shown verbatim, so nothing secret can leak through it. */
  function safeErrorCode(err) {
    var raw = err && (err.code || err.error_code || err.name);
    if (typeof raw === "string" && /^[a-z0-9_.-]{1,64}$/i.test(raw)) {
      return raw.toLowerCase();
    }
    if (err && Number.isInteger(err.status)) return "http_" + err.status;
    return "unknown";
  }

  function mapMfaError(err, context) {
    var code = safeErrorCode(err);
    var status = err && Number.isInteger(err.status) ? err.status : null;
    var hay = (code + " " + String((err && err.message) || "")).toLowerCase();
    var kind, message;
    if (/\b(mfa|totp|factor)\b.{0,40}?\b(disabled|not[_ ]enabled|not[_ ]allowed)\b|\b(disabled|not[_ ]enabled)\b.{0,40}?\b(mfa|totp)\b|\benroll\w*.{0,24}?\bdisabled\b/.test(hay)) {
      kind = "mfa_disabled";
      message = "MFA (TOTP) is disabled in the Supabase project settings, so enrolment cannot start. " +
        "Enable it first: Supabase Dashboard → Authentication → Multi-Factor Authentication → enable TOTP, then try enrolment again.";
    } else if (status === 429 || /rate[_ ]limit|too many requests|over_request/.test(hay)) {
      kind = "rate_limited";
      message = "Too many attempts — this is rate limited. Wait a minute, then try again with a fresh code.";
    } else if (/mfa_challenge_expired|challenge[^a-z0-9]{0,16}expired/.test(hay)) {
      kind = "challenge_expired";
      message = "The verification challenge expired before the code was checked. Enter a fresh 6-digit code and press Verify again.";
    } else if (/mfa_verification_(failed|rejected)|invalid[^a-z0-9]{0,16}(totp|code|otp)|totp[^a-z0-9]{0,16}invalid|code[^a-z0-9]{0,16}(expired|already used|reused)/.test(hay)) {
      kind = "invalid_code";
      message = "That code is invalid, expired, or already used. Wait for a fresh 6-digit code in the app and try again.";
    } else if (status === 401 || /session_(not_found|expired)|refresh_token|auth session missing|jwt expired|invalid jwt|not authenticated|unauthorized/.test(hay)) {
      kind = "session_expired";
      message = "Your admin session has expired. Sign out, sign in again, then retry enrolment.";
    } else if (/failed to fetch|network|fetch failed|load failed|abort|timed? ?out|connection/.test(hay) ||
               (err && err.name === "TypeError")) {
      kind = "network";
      message = "Network problem — the request did not reach the server. Check your connection and try again.";
    } else if (/factor[^a-z0-9]{0,24}(already exists|name conflict|conflict)|friendly_name/.test(hay)) {
      kind = "factor_conflict";
      message = "A pending (unverified) authenticator enrolment already exists for this account. " +
        "Press Enrol again to start a fresh attempt — the pending attempt is kept until a new one is verified.";
    } else if (/insufficient_aal|aal2 required/.test(hay)) {
      kind = "aal2_required";
      message = "This step needs a verified (aal2) session. Sign out, sign in completing the authenticator step, then retry.";
    } else {
      kind = "unknown";
      message = "MFA " + (context || "request") + " could not be completed (error code: " + code + "). " +
        "Try again; if it repeats, screenshot this error text only — never the QR code, setup key, or 6-digit code.";
    }
    return { kind: kind, code: code, message: message };
  }

  function reportMfaError(err, context) {
    var mapped = mapMfaError(err, context);
    // Redacted, code-only diagnostic. Never the message/secret/OTP/QR.
    try {
      console.warn("[jevexa-admin-mfa] " + context + " failed kind=" +
        mapped.kind + " code=" + mapped.code);
    } catch (_) { /* logging must never break the flow */ }
    return mapped;
  }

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

  async function listAllFactors(client) {
    var listed = await client.auth.mfa.listFactors();
    if (listed.error) throw listed.error;
    return (listed.data && listed.data.all) ||
      ((listed.data && listed.data.totp) || []);
  }

  async function verifiedTotpFactor(client) {
    var listed = await client.auth.mfa.listFactors();
    if (listed.error) throw listed.error;
    var totp = (listed.data && listed.data.totp) || [];
    return totp.find(function (f) { return f.status === "verified"; }) || null;
  }

  /* Post-verify confirmation: success is claimed only when the server
   * itself lists this factor as verified. One short retry covers
   * read-after-write lag; still unconfirmed => honest pending state. */
  async function confirmVerifiedFactor(client, factorId) {
    for (var attempt = 0; attempt < 2; attempt++) {
      var all = await listAllFactors(client);
      var found = all.find(function (f) { return f.id === factorId; });
      if (found && found.status === "verified") return found;
      if (attempt === 0) {
        await new Promise(function (resolve) { setTimeout(resolve, 600); });
      }
    }
    return null;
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

  /* Session freshness gate before enrolment: an expired/near-expiry
   * session is refreshed once; if that fails the admin is told to
   * sign in again instead of hitting a generic enrol error. */
  async function freshSession(client, fallback) {
    var out = await client.auth.getSession();
    var session = (out.data && out.data.session) || null;
    if (!session || !session.access_token) {
      throw { code: "session_not_found", status: 401, message: "auth session missing" };
    }
    var expiresAt = session.expires_at ? session.expires_at * 1000 : null;
    if (expiresAt && expiresAt - Date.now() < 60000 &&
        typeof client.auth.refreshSession === "function") {
      var refreshed = await client.auth.refreshSession();
      if (refreshed.error || !(refreshed.data && refreshed.data.session)) {
        throw refreshed.error ||
          { code: "session_expired", status: 401, message: "session expired" };
      }
      session = refreshed.data.session;
    }
    return session || fallback;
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
          var inFlight = false;
          recoveryToggle.addEventListener("click", function () {
            if (inFlight) return;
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
            if (inFlight) return;
            removeOverlay();
            try { await client.auth.signOut(); } catch (_) { /* reload anyway */ }
            location.reload();
          });

          verifyBtn.addEventListener("click", async function () {
            if (inFlight) return; // duplicate click / Enter guard
            var code = codeInput.value.trim();
            if (!code) { errorBox.textContent = "Enter your code first."; return; }
            if (mode === "totp" && !/^\d{6}$/.test(code)) {
              errorBox.textContent = "Enter the 6-digit code from your authenticator app.";
              return;
            }
            inFlight = true;
            verifyBtn.disabled = true;
            recoveryToggle.disabled = true;
            verifyBtn.textContent = "Verifying…";
            errorBox.textContent = "";
            try {
              if (mode === "totp") {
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
                if (!out.res.ok || !out.data.ok) {
                  throw {
                    code: out.res.status === 429 ? "over_request_rate_limit"
                      : out.res.status === 401 ? "session_not_found"
                      : "mfa_verification_failed",
                    status: out.res.status,
                    message: "recovery redeem rejected"
                  };
                }
                removeOverlay();
                resolve(session); // factor removed; panel forces re-enrolment
              }
            } catch (err) {
              var mapped = reportMfaError(err, "challenge verify");
              errorBox.textContent = mode === "recovery" &&
                mapped.kind === "invalid_code"
                ? "That recovery code is invalid or already used. Each recovery code works once."
                : mapped.message;
              inFlight = false;
              verifyBtn.disabled = false;
              recoveryToggle.disabled = false;
              verifyBtn.textContent = mode === "totp" ? "Verify and continue" : "Use recovery code";
              codeInput.select();
            }
          });
          codeInput.addEventListener("keydown", function (event) {
            if (event.key === "Enter") {
              if (event.preventDefault) event.preventDefault();
              verifyBtn.click();
            }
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

    var factor = null, pendingFactor = null, aal = null, status = null;
    try {
      var all = await listAllFactors(client);
      factor = all.find(function (f) {
        return f.factor_type === "totp" && f.status === "verified";
      }) || null;
      pendingFactor = all.find(function (f) {
        return f.factor_type === "totp" && f.status !== "verified";
      }) || null;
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
        ? "Authenticator enrolled and verified. Session level: " + (aal || "unknown") +
          ". Recovery codes remaining: " + (remaining === null ? "unknown" : remaining) +
          ". Enforcement: " + ((status && status.enforcement) || "log") + "."
        : pendingFactor
          ? "Pending enrolment exists but is NOT verified yet — MFA is not active. " +
            "Press Enrol to start a fresh attempt and finish by entering the app code. " +
            "Enforcement stays log-only until a factor is verified."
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

    var recoveryInFlight = false;
    /* Recovery generation is its own step: failure here never undoes
     * or hides a verified enrolment, and can be retried in place. */
    async function generateRecoveryCodes(container) {
      if (recoveryInFlight) return false;
      recoveryInFlight = true;
      container.innerHTML = "";
      container.appendChild(el("p", "Generating recovery codes…", CSS.note));
      try {
        var liveSession = await freshSession(client, session);
        var out = await api(liveSession, "/api/admin/mfa/recovery-codes", { method: "POST" });
        container.innerHTML = "";
        if (!out.res.ok || !out.data.ok || !Array.isArray(out.data.codes)) {
          var mapped = reportMfaError({
            code: out.res.status === 429 ? "over_request_rate_limit"
              : out.res.status === 401 ? "session_not_found"
              : out.res.status === 403 ? "insufficient_aal" : "http_" + out.res.status,
            status: out.res.status, message: "recovery generation rejected"
          }, "recovery generation");
          container.appendChild(el("p",
            "Recovery codes could not be generated yet. " + mapped.message, CSS.err));
          var retryBtn = el("button", "Retry generating recovery codes", CSS.btn);
          retryBtn.type = "button";
          retryBtn.addEventListener("click", function () {
            generateRecoveryCodes(container);
          });
          container.appendChild(retryBtn);
          return false;
        }
        showRecoveryCodes(container, out.data.codes);
        return true;
      } catch (err) {
        container.innerHTML = "";
        var mappedErr = reportMfaError(err, "recovery generation");
        container.appendChild(el("p",
          "Recovery codes could not be generated yet. " + mappedErr.message, CSS.err));
        var retry = el("button", "Retry generating recovery codes", CSS.btn);
        retry.type = "button";
        retry.addEventListener("click", function () {
          generateRecoveryCodes(container);
        });
        container.appendChild(retry);
        return false;
      } finally {
        recoveryInFlight = false;
      }
    }

    var enrolInFlight = false;
    async function startEnrol(replacingFactor, enrolBtn) {
      if (enrolInFlight) return; // duplicate click guard
      enrolInFlight = true;
      if (enrolBtn) enrolBtn.disabled = true;
      workBox.innerHTML = "";
      workBox.appendChild(el("p", "Preparing enrolment…", CSS.note));
      try {
        await freshSession(client, session);
        /* Preserve evidence: existing unverified factors are NOT
         * deleted before a new enrolment succeeds. A fresh friendly
         * name avoids a name conflict with a preserved pending
         * factor; stale unverified factors are cleaned up only
         * after the new factor is verified (below). */
        var existing = await listAllFactors(client);
        var hasPending = existing.some(function (f) {
          return f.factor_type === "totp" && f.status !== "verified";
        });
        var friendlyName = hasPending
          ? "JEVEXA Admin " + Date.now().toString(36)
          : "JEVEXA Admin";
        var enrolled = await client.auth.mfa.enroll({
          factorType: "totp", friendlyName: friendlyName
        });
        if (enrolled.error) throw enrolled.error;
        var factorId = enrolled.data.id;
        workBox.innerHTML = "";
        workBox.appendChild(el("p",
          "Status: pending — not verified yet. MFA becomes active only after the code below is verified.", CSS.note));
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
        codeInput.setAttribute("aria-label", "Authenticator code");
        var errorBox = el("p", "", CSS.err);
        errorBox.setAttribute("role", "alert");
        var verifyBtn = el("button", "Verify and finish enrolment", CSS.btn + ";margin-top:10px");
        verifyBtn.type = "button";
        var cancelBtn = el("button", "Cancel this attempt", CSS.btnGhost + ";margin-top:10px;margin-left:10px");
        cancelBtn.type = "button";
        workBox.append(codeInput, errorBox, verifyBtn, cancelBtn);
        codeInput.focus();

        cancelBtn.addEventListener("click", function () {
          // The unverified factor is intentionally left in place as
          // evidence; it grants nothing and is cleaned up after a
          // later successful verification.
          enrolInFlight = false;
          if (enrolBtn) enrolBtn.disabled = false;
          workBox.innerHTML = "";
          workBox.appendChild(el("p",
            "Enrolment attempt cancelled — status: not verified. MFA is not active. Press Enrol to try again.", CSS.note));
        });

        var verifyInFlight = false;
        verifyBtn.addEventListener("click", async function () {
          if (verifyInFlight) return; // duplicate click / Enter guard
          var code = codeInput.value.trim();
          if (!/^\d{6}$/.test(code)) {
            errorBox.textContent = "Enter the 6-digit code from your authenticator app.";
            return;
          }
          verifyInFlight = true;
          verifyBtn.disabled = true;
          cancelBtn.disabled = true;
          verifyBtn.textContent = "Verifying…";
          errorBox.textContent = "";
          try {
            await challengeAndVerify(client, factorId, code);
            var confirmed = await confirmVerifiedFactor(client, factorId);
            if (!confirmed) {
              var pendingErr = reportMfaError(
                { code: "mfa_factor_not_confirmed", message: "post-verify listFactors did not confirm" },
                "enrolment confirmation");
              errorBox.textContent =
                "Status: pending — the code was accepted but the server has not confirmed a verified factor yet, " +
                "so MFA is not claimed active. Refresh the panel and check the status before relying on it. " +
                "(error code: " + pendingErr.code + ")";
              verifyInFlight = false;
              verifyBtn.disabled = false;
              cancelBtn.disabled = false;
              verifyBtn.textContent = "Verify and finish enrolment";
              return;
            }
            /* Verified + confirmed. Only now clean up stale factors:
             * the replaced verified factor and any preserved
             * unverified attempts. Best-effort; failure here does
             * not undo the verified enrolment. */
            try {
              var after = await listAllFactors(client);
              for (var i = 0; i < after.length; i++) {
                var f = after[i];
                if (f.factor_type === "totp" && f.id !== factorId &&
                    (f.status !== "verified" ||
                     (replacingFactor && f.id === replacingFactor.id))) {
                  await client.auth.mfa.unenroll({ factorId: f.id })
                    .catch(function () {});
                }
              }
            } catch (_) { /* cleanup is best-effort after verification */ }
            enrolInFlight = false;
            workBox.innerHTML = "";
            workBox.appendChild(el("p",
              "Status: verified. Authenticator enrolment is confirmed by the server. Now generate and save your recovery codes.", CSS.ok));
            var recoveryBox = el("div", null, "margin-top:12px");
            workBox.appendChild(recoveryBox);
            await generateRecoveryCodes(recoveryBox);
            var doneBtn = el("button", "Done — refresh MFA status", CSS.btnGhost + ";margin-top:12px");
            doneBtn.type = "button";
            doneBtn.addEventListener("click", refresh);
            workBox.appendChild(doneBtn);
          } catch (err) {
            var mapped = reportMfaError(err, "enrolment verify");
            errorBox.textContent = "Status: not verified yet. " + mapped.message;
            verifyInFlight = false;
            verifyBtn.disabled = false;
            cancelBtn.disabled = false;
            verifyBtn.textContent = "Verify and finish enrolment";
            codeInput.select();
          }
        });
        codeInput.addEventListener("keydown", function (event) {
          if (event.key === "Enter") {
            if (event.preventDefault) event.preventDefault();
            verifyBtn.click();
          }
        });
      } catch (err) {
        enrolInFlight = false;
        if (enrolBtn) enrolBtn.disabled = false;
        var mappedStart = reportMfaError(err, "enrolment start");
        workBox.innerHTML = "";
        workBox.appendChild(el("p",
          "Status: failed — enrolment did not start, and MFA is not active. " +
          mappedStart.message, CSS.err));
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
      startEnrol(factor, enrolBtn);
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
        var recoveryBox = el("div", null, null);
        workBox.innerHTML = "";
        workBox.appendChild(recoveryBox);
        generateRecoveryCodes(recoveryBox);
      });
      actionBox.appendChild(recoveryBtn);
    }
  }

  window.JevexaAdminMfa = {
    gate: gate,
    renderPanel: renderPanel,
    /* Exposed for automated tests only; no secrets pass through here. */
    internals: { mapMfaError: mapMfaError, safeErrorCode: safeErrorCode }
  };
})();
