// Public "delete your Cumulus ID" page. Linked from every Infinitum app (Settings, Account) and from the
// Google Play listing as the account-deletion URL. Signed out, it sends the person to sign in and come back.
(() => {
  const root = document.getElementById("root");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const here = "/account/delete";
  const signIn = `/?next=${encodeURIComponent(here)}&for=${encodeURIComponent("Cumulus ID")}`;
  const lead = `<p class="lead">Deleting your Cumulus ID signs you out everywhere and removes your account and the data tied to it. You have 30 days to change your mind: sign in again and the request is cancelled.</p>`;
  const show = (html) => { root.innerHTML = html; };
  const doneView = (dueAt) => show(`<h1>Deletion requested</h1><p class="lead">You are signed out. Your Cumulus ID will be erased on ${esc(new Date(dueAt).toUTCString())}. Sign in again before then to keep it.</p>`);
  const confirmView = () => {
    show(`<h1>Delete your Cumulus ID</h1>${lead}
      <form id="f"><label>Type DELETE to confirm<input name="confirm" autocomplete="off" spellcheck="false" required></label>
      <div class="error" id="err" role="alert"></div><button type="submit">Delete my Cumulus ID</button></form>`);
    const form = document.getElementById("f");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const err = document.getElementById("err");
      err.textContent = "";
      if (form.confirm.value !== "DELETE") { err.textContent = "Type DELETE exactly, in capitals."; return; }
      try {
        const r = await fetch("/api/account/delete", { method: "POST", headers: { "content-type": "application/json", "x-spectre": "1" }, body: JSON.stringify({ confirm: "DELETE" }) });
        const out = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(out.error || "Something went wrong. Please try again.");
        doneView(out.dueAt);
      } catch (x) { err.textContent = x.message; }
    };
  };
  const signedOut = () => show(`<h1>Delete your Cumulus ID</h1>${lead}<p><a class="btn-link" href="${esc(signIn)}">Sign in to continue</a></p>`);
  fetch("/api/account/status").then((r) => r.json()).then((s) => (s.signedIn ? confirmView() : signedOut())).catch(signedOut);
})();
