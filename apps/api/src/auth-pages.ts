const PAGE_STYLE = `
  :root { color-scheme: light dark; --bg:#ffffff; --panel:#ffffff; --ink:#09090b; --muted:#52525b; --line:#e4e4e7; --input:#d4d4d8; --primary:#18181b; --primary-fg:#fafafa; --secondary:#f4f4f5; --secondary-fg:#18181b; --danger-bg:#fef2f2; --danger-line:#fecaca; --danger:#991b1b; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#09090b; --panel:#111113; --ink:#fafafa; --muted:#a1a1aa; --line:#27272a; --input:#27272a; --primary:#fafafa; --primary-fg:#18181b; --secondary:#27272a; --secondary-fg:#fafafa; --danger-bg:#2a1215; --danger-line:#7f1d1d; --danger:#fecaca; }
  }
  * { box-sizing: border-box; }
  html, body { width:100%; max-width:100%; margin:0; overflow-x:clip; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:var(--bg); color:var(--ink); -webkit-font-smoothing: antialiased; }
  button, input { font: inherit; min-width:0; }
  header { min-height:56px; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:0 20px; border-bottom:1px solid var(--line); background:var(--bg); }
  header a { color:var(--muted); font-size:13px; font-weight:500; text-decoration:none; padding:6px 10px; border-radius:6px; transition:color .15s, background .15s; }
  header a:hover { color:var(--ink); background:var(--secondary); }
  h1 { font-size:15px; font-weight:700; letter-spacing:-0.015em; line-height:1.2; margin:0; }
  h2 { font-size:20px; font-weight:650; letter-spacing:-0.02em; line-height:1.25; margin:0; }
  p { margin:0; font-size:13.5px; line-height:1.5; color:var(--muted); text-wrap:pretty; }
  main { min-height:calc(100dvh - 56px); display:flex; align-items:flex-start; justify-content:center; padding:clamp(24px, 9vh, 80px) 16px 40px; }
  label { display:block; font-size:13px; font-weight:500; color:var(--ink); margin-bottom:6px; }
  input { width:100%; height:38px; border:1px solid var(--input); border-radius:6px; padding:0 12px; background:var(--bg); color:var(--ink); font-size:14px; transition:border-color .15s, box-shadow .15s; }
  input:focus-visible { outline:none; border-color:var(--ink); box-shadow:0 0 0 2px color-mix(in srgb, var(--ink) 18%, transparent); }
  button { display:inline-flex; align-items:center; justify-content:center; gap:8px; width:100%; min-height:40px; border:1px solid transparent; border-radius:6px; background:var(--primary); color:var(--primary-fg); font-size:14px; font-weight:500; padding:0 14px; cursor:pointer; transition:opacity .15s, background .15s; }
  button:hover:not(:disabled) { opacity:.9; }
  button:focus-visible { outline:none; box-shadow:0 0 0 2px var(--bg), 0 0 0 4px var(--ink); }
  button.secondary { background:var(--bg); color:var(--ink); border-color:var(--line); }
  button.secondary:hover:not(:disabled) { opacity:1; background:var(--secondary); }
  button:disabled { cursor:not-allowed; opacity:.5; }
  .stack { display:flex; flex-direction:column; gap:14px; }
  .row { display:flex; gap:8px; align-items:center; }
  .panel { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:24px; box-shadow:0 1px 2px rgba(0, 0, 0, 0.04); }
  .meta { color:var(--muted); font-size:12.5px; display:flex; flex-wrap:wrap; gap:8px; }
  .auth-card { width:min(384px, 100%); }
  .divider { display:flex; align-items:center; gap:12px; color:var(--muted); font-size:12px; }
  .divider::before, .divider::after { content:""; flex:1; height:1px; background:var(--line); }
  .status-note { font-size:12.5px; color:var(--muted); }
  .error { border:1px solid var(--danger-line); border-radius:8px; background:var(--danger-bg); color:var(--danger); padding:10px 12px; font-size:13px; line-height:1.45; }
  .hidden, [hidden] { display:none !important; }
`;

export const LOGIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenMemory Login</title>
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <header><h1>OpenMemory</h1><a href="/">Dashboard</a></header>
  <main>
    <div class="panel auth-card stack">
      <div class="stack" style="gap:4px">
        <h2>Sign in to OpenMemory</h2>
        <p>Sign in with GitHub or a one-time email&nbsp;code.</p>
      </div>
      <div id="error" role="alert" class="error hidden"></div>
      <div id="providers" class="stack" hidden></div>
      <div id="emailDivider" class="divider" hidden>Or continue with email</div>
      <p id="status" role="status" class="status-note">Checking sign-in availability…</p>
      <form id="authForm" class="stack">
        <div><label for="email">Email</label><input id="email" autocomplete="email" placeholder="you@example.com" required type="email" /></div>
        <button id="sendCode" disabled type="submit">Send sign-in code</button>
      </form>
      <form id="verifyForm" class="stack" hidden>
        <div><label for="otp">Email code</label><input id="otp" autocomplete="one-time-code" inputmode="numeric" pattern="\\s*(?:[0-9]\\s*){6}" placeholder="123456" maxlength="16" minlength="6" required /></div>
        <button id="verifyCode" disabled type="submit">Verify and sign in</button>
      </form>
    </div>
  </main>
  <script>
    const form = document.querySelector("#authForm");
    const verifyForm = document.querySelector("#verifyForm");
    const email = document.querySelector("#email");
    const otp = document.querySelector("#otp");
    const sendCode = document.querySelector("#sendCode");
    const verifyCode = document.querySelector("#verifyCode");
    const error = document.querySelector("#error");
    const status = document.querySelector("#status");
    const providers = document.querySelector("#providers");
    const emailDivider = document.querySelector("#emailDivider");
    let sentEmail = "";
    let emailEnabled = false;
    let busy = false;
    function nextURL() {
      try {
        const next = new URL(new URLSearchParams(location.search).get("redirect") || "/", location.origin);
        if (next.origin === location.origin && next.protocol === location.protocol && !next.username && !next.password) return next.href;
      } catch {}
      return location.origin + "/";
    }
    function showError(message) { error.textContent = message; error.classList.remove("hidden"); }
    // /api/auth/oauth2/authorize sends signed-out clients here with a signed query.
    // Handing it back with sign-in lets Better Auth resume the authorization.
    function pendingOAuth() {
      const query = new URLSearchParams(location.search);
      if (!query.has("sig") || !query.has("client_id")) return {};
      if (Number(query.get("exp")) * 1000 <= Date.now()) return {};
      return { oauth_query: location.search.slice(1) };
    }
    if (new URLSearchParams(location.search).has("sig") && !pendingOAuth().oauth_query) {
      showError("This connection request expired. Sign in, then start the connection again from your client.");
    }
    // Failed sign-ins and authorizations arrive as ?error=. Only fixed messages
    // are shown: the query string is not ours to repeat.
    const authError = new URLSearchParams(location.search).get("error");
    if (authError !== null) {
      const invalidClient = "This connection request is not valid. Start it again from your client.";
      const staleSignIn = "That sign-in attempt expired or could not be verified. Please try again.";
      showError(new Map([
        ["access_denied", "Sign-in was cancelled. Choose how to sign in to try again."],
        ["account_not_linked", "This email already has an account. Sign in with an email code instead."],
        ["signup_disabled", "New accounts are not open. Use an invited email address."],
        ["state_not_found", staleSignIn],
        ["state_mismatch", staleSignIn],
        ["state_invalid", staleSignIn],
        ["invalid_client", invalidClient],
        ["invalid_redirect", invalidClient],
        ["client_disabled", invalidClient],
      ]).get(authError) || "Sign-in could not be completed. Please try again.");
      // Drop the error so a retry, and any signed OAuth query, stay intact.
      const rest = new URLSearchParams(location.search);
      rest.delete("error");
      rest.delete("error_description");
      history.replaceState(null, "", location.pathname + (rest.size ? "?" + rest : ""));
    }
    function setBusy(value) {
      busy = value;
      sendCode.disabled = value || !emailEnabled;
      verifyCode.disabled = value || !emailEnabled || !sentEmail;
      email.disabled = value;
    }
    async function auth(path, body, fallbackMessage) {
      const response = await fetch(path, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      let payload = null;
      try { payload = await response.json(); } catch {}
      if (!response.ok) {
        const message = typeof payload?.message === "string" && payload.message.trim() ? payload.message.trim() : fallbackMessage;
        throw new Error(message);
      }
      return payload;
    }
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (busy || !emailEnabled) return;
      setBusy(true);
      error.classList.add("hidden");
      sentEmail = "";
      otp.value = "";
      verifyForm.hidden = true;
      try {
        const requestedEmail = email.value.trim();
        await auth(
          "/api/auth/email-otp/send-verification-otp",
          { email: requestedEmail, type: "sign-in" },
          "Unable to send a sign-in code. Please try again later.",
        );
        sentEmail = requestedEmail;
        status.textContent = "If this address is eligible, a sign-in code has been sent. Check your inbox.";
        verifyForm.hidden = false;
        sendCode.textContent = "Send another code";
        if (typeof otp.focus === "function") otp.focus();
      } catch (caught) {
        showError(
          caught instanceof Error && caught.message
            ? caught.message
            : "Unable to send a sign-in code. Please try again later.",
        );
      }
      finally { setBusy(false); }
    };
    email.oninput = () => { sentEmail = ""; otp.value = ""; verifyForm.hidden = true; setBusy(false); };
    verifyForm.onsubmit = async (event) => {
      event.preventDefault();
      if (busy || !emailEnabled || !sentEmail) return;
      setBusy(true);
      error.classList.add("hidden");
      try {
        const code = otp.value.replace(/\\s+/g, "");
        const pending = pendingOAuth();
        const result = await auth(
          "/api/auth/sign-in/email-otp",
          { email: sentEmail, otp: code, ...pending },
          "Sign-in could not be completed. Check your code or request another.",
        );
        otp.value = "";
        // With a pending authorization the server answers with where to go next:
        // consent, or the client's registered redirect URI.
        location.href = pending.oauth_query && result?.redirect ? result.url : nextURL();
      } catch (caught) {
        otp.value = "";
        showError(
          caught instanceof Error && caught.message
            ? caught.message
            : "Sign-in could not be completed. Check your code or request another.",
        );
      }
      finally { setBusy(false); }
    };
    async function loadCapabilities() {
      try {
        const response = await fetch("/api/auth/capabilities", { credentials: "include" });
        if (!response.ok) throw new Error();
        const capabilities = await response.json();
        emailEnabled = capabilities.emailOTP === true;
        const availableSocial = Array.isArray(capabilities.socialProviders)
          ? ["github", "google"].filter((provider) => capabilities.socialProviders.includes(provider))
          : [];
        const hasSocial = availableSocial.length > 0;
        providers.hidden = !hasSocial;
        form.hidden = !emailEnabled && hasSocial;
        if (emailDivider) emailDivider.hidden = !(hasSocial && emailEnabled);
        if (hasSocial && emailEnabled) sendCode.className = "secondary";
        setBusy(false);
        status.textContent = emailEnabled
          ? hasSocial
            ? ""
            : "Enter your email to receive a one-time sign-in code."
          : hasSocial
            ? "Sign in with your connected account above."
            : "Email sign-in is currently unavailable. Contact your administrator.";
        status.hidden = status.textContent === "";
        for (const provider of availableSocial) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = provider === "github" ? "provider-github" : "secondary";
          button.textContent = provider === "google" ? "Continue with Google" : "Continue with GitHub";
          button.onclick = async () => {
            if (busy) return;
            setBusy(true);
            error.classList.add("hidden");
            try {
              const result = await auth(
                "/api/auth/sign-in/social",
                { provider, callbackURL: nextURL(), errorCallbackURL: location.origin + "/login" + location.search, ...pendingOAuth() },
                "Provider sign-in is currently unavailable. Please try again later.",
              );
              const target = new URL(result.url);
              if (target.protocol !== "https:") throw new Error();
              location.href = target.href;
            } catch (caught) {
              showError(
                caught instanceof Error && caught.message
                  ? caught.message
                  : "Provider sign-in is currently unavailable. Please try again later.",
              );
            }
            finally { setBusy(false); }
          };
          providers.appendChild(button);
        }
      } catch { status.textContent = "Sign-in is currently unavailable. Please try again later."; }
    }
    loadCapabilities();
  </script>
</body>
</html>`;

export const CONSENT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenMemory Consent</title>
  <style>${PAGE_STYLE}</style>
</head>
<body>
  <header><h1>OpenMemory</h1></header>
  <main>
    <div class="panel auth-card">
      <div class="stack">
        <h2>Authorize client</h2>
        <p class="meta" id="clientSiteRow" style="overflow-wrap:anywhere;font-size:1.05rem" hidden>Identified by the website: <strong><bdi id="clientSite"></bdi></strong>. Anyone can publish a client at any address, so only allow it if you trust this site.</p>
        <p class="meta" style="overflow-wrap:anywhere">App name (chosen by the app, not verified): <strong><bdi id="clientName">Loading...</bdi></strong></p>
        <p class="meta" style="overflow-wrap:anywhere">Sends you back to: <strong><bdi id="redirectHost"></bdi></strong></p>
        <p class="meta" id="details"></p>
        <div id="error" class="error hidden"></div>
        <div class="row"><button id="approve">Allow</button><button id="deny" class="secondary">Deny</button></div>
      </div>
    </div>
  </main>
  <script>
    const params = new URLSearchParams(location.search);
    const scope = params.get("scope") || "";
    details.textContent = "Requested access: " + (scope || "default OpenMemory access");
    // Anyone can register a client, so both values are rendered as text only.
    // A client_id that is an https URL names the site the app's metadata came
    // from. The parsed hostname, not the raw string, is what the user sees.
    try {
      const site = new URL(params.get("client_id") || "");
      if (site.protocol === "https:") {
        clientSite.textContent = site.hostname;
        clientSiteRow.hidden = false;
      }
    } catch {}
    try {
      const target = new URL(params.get("redirect_uri"));
      redirectHost.textContent = target.host || target.protocol;
    } catch { redirectHost.textContent = "Unknown"; }
    async function loadClientName() {
      const clientId = params.get("client_id");
      if (!clientId) { clientName.textContent = "Unknown client"; return; }
      try {
        const response = await fetch("/api/auth/oauth2/public-client?client_id=" + encodeURIComponent(clientId), { credentials: "include" });
        const client = response.ok ? await response.json() : null;
        clientName.textContent = (client && client.client_name) || "Unnamed client " + clientId;
      } catch { clientName.textContent = "Unnamed client " + clientId; }
    }
    loadClientName();
    function showError(message) { error.textContent = message; error.classList.remove("hidden"); }
    async function consent(accept) {
      const response = await fetch("/api/auth/oauth2/consent", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ accept, scope, oauth_query: location.search.slice(1) }) });
      if (!response.ok) throw new Error(await response.text());
      const data = await response.json().catch(() => ({}));
      if (data && data.url) location.href = data.url;
      else if (data && data.redirectURL) location.href = data.redirectURL;
      else location.href = "/";
    }
    approve.onclick = () => consent(true).catch((caught) => showError(caught.message));
    deny.onclick = () => consent(false).catch((caught) => showError(caught.message));
  </script>
</body>
</html>`;

// RFC 8628 verification page. Opening it, or the link a device prints, never
// claims or approves a code: Continue looks the code up and Allow approves it.
export const DEVICE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenMemory Device Sign-in</title>
  <style>${PAGE_STYLE}
  h2:focus { outline:none; }
  a { color:var(--ink); }
  ul { margin:0; padding-left:18px; font-size:13.5px; line-height:1.6; }
  .wrap { overflow-wrap:anywhere; }
  .code { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:24px; font-weight:650; letter-spacing:0.06em; color:var(--ink); }
  .warning { border:1px solid var(--input); border-radius:8px; background:var(--secondary); color:var(--secondary-fg); padding:10px 12px; }
  </style>
</head>
<body>
  <header><h1>OpenMemory</h1><a href="/">Dashboard</a></header>
  <main>
    <div class="panel auth-card stack">
      <form id="codeStep" class="stack">
        <h2 id="codeTitle" tabindex="-1">Connect a device</h2>
        <p id="codeHelp">Enter the code shown on the device you want to connect.</p>
        <div><label for="userCode">Device code</label><input id="userCode" aria-describedby="codeHelp" autocapitalize="characters" autocomplete="off" maxlength="64" placeholder="ABCD-2345" required spellcheck="false" /></div>
        <p id="codeAccountRow" class="wrap" hidden>Signed in as <strong><bdi id="codeAccount"></bdi></strong>. <a id="switchAccount" href="/login">Use a different account</a></p>
        <button id="continue" type="submit">Continue</button>
      </form>
      <section id="reviewStep" class="stack" aria-labelledby="reviewTitle" hidden>
        <h2 id="reviewTitle" tabindex="-1">Allow this device?</h2>
        <div>
          <p>Allow only if this code matches the one on your own device:</p>
          <p id="reviewCode" class="code wrap"></p>
        </div>
        <p class="warning"><strong>Do not allow this if you did not start it yourself, or if someone sent you this link or code.</strong> They would get access to your memories.</p>
        <p id="clientSiteRow" class="wrap" hidden>Claims to be from the website <strong><bdi id="clientSite"></bdi></strong>. This is not verified: any device can claim it, even if you trust that site.</p>
        <p class="wrap">App name (chosen by the app, not verified): <strong><bdi id="clientName"></bdi></strong></p>
        <p class="wrap">Your account: <strong><bdi id="reviewAccount"></bdi></strong></p>
        <div>
          <p>This device will be able to:</p>
          <ul id="access"></ul>
          <p class="wrap status-note">Requested scopes: <bdi id="scopes"></bdi></p>
        </div>
        <div class="row"><button id="allow" type="button">Allow</button><button id="deny" type="button" class="secondary">Deny</button></div>
      </section>
      <section id="endStep" class="stack" aria-labelledby="endTitle" hidden>
        <h2 id="endTitle" tabindex="-1" aria-describedby="endText"></h2>
        <p id="endText"></p>
        <button id="restart" type="button" class="secondary">Enter another code</button>
      </section>
      <div id="error" role="alert" class="error hidden"></div>
      <p id="progress" role="status" class="status-note"></p>
    </div>
  </main>
  <script>
    const el = (id) => document.getElementById(id);
    const input = el("userCode");
    let reviewed = "";
    let busy = false;
    const NETWORK = "Could not reach OpenMemory. Check your connection and try again.";
    const UNAVAILABLE = "Something went wrong. Please try again in a minute.";
    const UNKNOWN = "That code was not recognized. Check it against your device, or start again there to get a new code.";
    const ENDINGS = {
      allowed: ["Device allowed", "Return to your device to finish. You can close this page."],
      denied: ["Request denied", "The device was not given access. You can close this page."],
      expired: ["This code has expired", "Start again on your device to get a new code."],
      used: ["This code was already used", "It has already been allowed or denied. If your device is still waiting, start again there to get a new code."],
      other: ["This code belongs to another account", "It was opened by someone signed in to a different account, so you cannot allow it here. If this is your device, start again there to get a new code."],
    };
    const ACCESS = new Map([
      ["openid", "Confirm who you are"],
      ["profile", "See your name and picture"],
      ["email", "See your email address"],
      ["offline_access", "Stay connected without asking you again"],
      ["memory:read", "Read your memories"],
      ["memory:write", "Add, change and forget your memories"],
      ["memory:shared:read", "Read memories shared with you in workspaces"],
    ]);
    const normalize = (value) => value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    const grouped = (code) => (code.match(/.{1,4}/g) || []).join("-");
    const loginURL = (code) =>
      "/login?redirect=" + encodeURIComponent("/device" + (code ? "?user_code=" + encodeURIComponent(code) : ""));

    // Only fixed messages are shown. Server and query text is never repeated.
    function showError(message) {
      el("error").textContent = message;
      el("error").classList.toggle("hidden", !message);
    }
    function setBusy(value, message) {
      busy = value;
      for (const id of ["continue", "allow", "deny"]) el(id).disabled = value;
      el("progress").textContent = value ? message : "";
    }
    function show(step) {
      showError("");
      for (const name of ["code", "review", "end"]) el(name + "Step").hidden = name !== step;
      el(step + "Title").focus();
    }
    function end(kind) {
      el("endTitle").textContent = ENDINGS[kind][0];
      el("endText").textContent = ENDINGS[kind][1];
      el("restart").hidden = kind === "allowed" || kind === "denied";
      show("end");
    }
    async function request(path, body) {
      const response = await fetch("/api/auth" + path, {
        credentials: "include",
        signal: AbortSignal.timeout(20000),
        ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data, error: data && data.error };
    }
    // The signed-in account, or null when signed out. Throws when unknown, so
    // an outage is never mistaken for being signed out.
    async function currentAccount() {
      const session = await request("/get-session");
      if (session.status === 401) return null;
      if (!session.ok) throw new Error("unavailable");
      const user = session.data && session.data.user;
      return user ? user.email || user.name || "Unknown account" : null;
    }
    async function clientLabel(clientId) {
      try {
        const client = await request("/oauth2/public-client?client_id=" + encodeURIComponent(clientId));
        if (client.ok && client.data && client.data.client_name) return client.data.client_name;
      } catch {}
      return "Unnamed app " + clientId;
    }
    function describeAccess(scope) {
      const scopes = [...new Set(String(scope || "").split(" ").filter(Boolean))];
      const lines = scopes.map((name) => ACCESS.get(name) || "Other access: " + name);
      el("access").replaceChildren(...(lines.length ? lines : ["Nothing specific was requested"]).map((line) => {
        const item = document.createElement("li");
        item.className = "wrap";
        item.textContent = line;
        return item;
      }));
      el("scopes").textContent = scopes.join(" ") || "none";
    }
    function describeSite(clientId) {
      el("clientSiteRow").hidden = true;
      try {
        const site = new URL(clientId);
        if (site.protocol !== "https:") return;
        el("clientSite").textContent = site.hostname;
        el("clientSiteRow").hidden = false;
      } catch {}
    }
    async function lookUp(code) {
      const account = await currentAccount();
      if (!account) { location.href = loginURL(code); return; }
      const { ok, data, error } = await request("/device?user_code=" + encodeURIComponent(code));
      if (error === "expired_token") return end("expired");
      if (error === "invalid_request") { showError(UNKNOWN); input.focus(); return; }
      if (!ok || !data) return showError(UNAVAILABLE);
      if (data.status === "approved" || data.status === "denied") return end("used");
      if (data.status !== "pending") return showError(UNAVAILABLE);
      // Only the account that claimed the code is told which app is asking.
      if (!data.client_id) return end("other");
      const name = await clientLabel(data.client_id);
      reviewed = code;
      el("reviewCode").textContent = grouped(code);
      el("clientName").textContent = name;
      el("reviewAccount").textContent = account;
      describeSite(data.client_id);
      describeAccess(data.scope);
      show("review");
    }
    async function decide(accept) {
      const { ok, status, data, error } = await request(accept ? "/device/approve" : "/device/deny", { userCode: reviewed });
      if (ok && data && data.success === true) return end(accept ? "allowed" : "denied");
      if (status === 401) { location.href = loginURL(reviewed); return; }
      if (error === "expired_token") return end("expired");
      if (error === "access_denied") return end("other");
      // The code was known a moment ago, so it has been decided since.
      if (error === "invalid_request") return end("used");
      showError(UNAVAILABLE);
    }
    async function run(message, action) {
      if (busy) return;
      const focused = document.activeElement;
      setBusy(true, message);
      showError("");
      try { await action(); }
      catch (caught) { showError(caught instanceof Error && caught.message === "unavailable" ? UNAVAILABLE : NETWORK); }
      finally {
        setBusy(false);
        // Disabling the pressed button drops focus. Give it back on failure.
        if (focused && document.activeElement === document.body) focused.focus();
      }
    }
    el("codeStep").onsubmit = (event) => {
      event.preventDefault();
      const code = normalize(input.value);
      if (!code) { showError("Enter the code shown on your device."); input.focus(); return; }
      input.value = grouped(code);
      run("Checking the code…", () => lookUp(code));
    };
    el("allow").onclick = () => run("Allowing…", () => decide(true));
    el("deny").onclick = () => run("Denying…", () => decide(false));
    el("switchAccount").onclick = () => { el("switchAccount").href = loginURL(normalize(input.value)); };
    el("restart").onclick = () => { reviewed = ""; input.value = ""; show("code"); };

    const linked = normalize(new URLSearchParams(location.search).get("user_code") || "");
    input.value = grouped(linked);
    // Sign in first when a link brought a code. A failure here is reported when
    // the person presses Continue.
    currentAccount().then((account) => {
      if (account) {
        el("codeAccount").textContent = account;
        el("codeAccountRow").hidden = false;
      } else if (linked && !busy) location.replace(loginURL(linked));
    }).catch(() => {});
  </script>
</body>
</html>`;

