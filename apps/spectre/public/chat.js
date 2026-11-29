// Public +SPCTR web chat page. Reads ?k=<key>. A visitor leaves their name, an email or phone and a
// message; the business replies by email or text (this isn't a live chat, and the page says so).
(() => {
  const root = document.getElementById("root");
  const key = new URLSearchParams(location.search).get("k") || "";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const foot = '<p class="foot">Powered by +SPCTR<sup>™</sup></p>';
  const fail = (msg) => { root.innerHTML = `<p class="muted">${esc(msg)}</p>${foot}`; };
  if (!/^[A-Za-z0-9_-]{12,40}$/.test(key)) return fail("This chat isn't available.");
  const url = `/api/public/chat/${encodeURIComponent(key)}`;

  fetch(url).then(async (r) => {
    const p = await r.json();
    if (!r.ok) return fail(p.error || "This chat isn't available.");
    document.title = p.title;
    root.innerHTML = `
      <h1>${esc(p.title)}</h1>
      ${p.greeting ? `<p class="lead">${esc(p.greeting)}</p>` : ""}
      <form id="chat" novalidate>
        <label>Your name<input name="name" autocomplete="name" required maxlength="120"></label>
        <label>Email<input name="email" type="email" autocomplete="email" maxlength="200"></label>
        <label>Phone (optional if you leave an email)<input name="phone" type="tel" autocomplete="tel" maxlength="40"></label>
        <label>Message<textarea name="message" required maxlength="2000" rows="5"></textarea></label>
        <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
        <div class="error" id="err" role="alert"></div>
        <button>Send message</button>
        <p class="muted small">We reply by email or text, usually within a business day.</p>
      </form>${foot}`;
    const f = document.getElementById("chat");
    const err = document.getElementById("err");
    f.oninput = () => { err.textContent = ""; };
    f.onsubmit = async (e) => {
      e.preventDefault();
      err.textContent = "";
      const body = Object.fromEntries(new FormData(f));
      if (!String(body.name).trim()) { err.textContent = "Please tell us your name."; return; }
      if (!String(body.email).trim() && !String(body.phone).trim()) { err.textContent = "Please leave an email address or phone number so we can reply."; return; }
      if (!String(body.message).trim()) { err.textContent = "Write a message."; return; }
      const btn = f.querySelector("button");
      btn.disabled = true;
      try {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-spectre": "1" }, body: JSON.stringify(body) });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || "Something went wrong. Please try again.");
        root.innerHTML = `<h1>${esc(p.title)}</h1><p class="done">${esc(out.message)}</p>${foot}`;
      } catch (e2) {
        err.textContent = e2.message;
        btn.disabled = false;
      }
    };
  }).catch(() => fail("Couldn't load this chat. Please try again."));
})();
