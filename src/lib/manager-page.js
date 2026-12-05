'use strict'
// Small pairing page served by the multi-number manager at its own address.

function managerPairingPage({ max = 10 } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>White MD — Link a number</title>
<style>
  :root { color-scheme: dark; --bg:#0b0f14; --card:#121922; --line:#223041; --text:#eef4fb; --muted:#8fa3b8; --accent:#25d366; --err:#ef4444; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); min-height:100vh; display:grid; place-items:center; padding:24px; }
  .card { width:100%; max-width:460px; background:var(--card); border:1px solid var(--line); border-radius:16px; padding:28px; }
  h1 { margin:0 0 6px; font-size:22px; }
  p { color:var(--muted); font-size:14px; line-height:1.5; margin:0 0 16px; }
  label { display:block; font-size:12px; font-weight:600; color:var(--muted); margin:12px 0 6px; text-transform:uppercase; letter-spacing:.05em; }
  input { width:100%; padding:12px 14px; border-radius:10px; border:1px solid var(--line); background:#0c1219; color:var(--text); font-size:15px; }
  button { width:100%; margin-top:14px; padding:12px 16px; border-radius:10px; border:0; background:var(--accent); color:#06210f; font-weight:700; font-size:15px; cursor:pointer; }
  button.small { width:auto; margin:0; padding:6px 10px; font-size:12px; background:#1c2734; color:var(--text); }
  button:disabled { opacity:.5; cursor:not-allowed; }
  .code-box { margin-top:18px; padding:18px; border-radius:12px; border:1px dashed var(--accent); background:rgba(37,211,102,.08); text-align:center; }
  .code { font-family:ui-monospace,monospace; font-size:28px; font-weight:800; letter-spacing:.15em; color:var(--accent); }
  .msg { margin-top:12px; font-size:13px; color:var(--muted); }
  .msg.err { color:var(--err); }
  .hidden { display:none; }
  ul { list-style:none; padding:0; margin:18px 0 0; }
  li { display:flex; justify-content:space-between; align-items:center; gap:10px; padding:10px 0; border-top:1px solid var(--line); font-size:14px; }
  .on { color:var(--accent); } .off { color:var(--muted); }
</style>
</head>
<body>
<main class="card">
  <h1>White MD</h1>
  <p>Link a WhatsApp number to bring the bot online. Up to ${Number(max) || 10} numbers can be linked. <span id="count"></span></p>
  <div id="secretWrap" class="hidden">
    <label for="secret">Pairing secret</label>
    <input id="secret" type="password" />
  </div>
  <label for="phone">WhatsApp number (country code first, digits only)</label>
  <input id="phone" type="tel" placeholder="254712345678" autocomplete="tel" />
  <button id="pairBtn">Get pairing code</button>
  <div id="codeBox" class="code-box hidden">
    <div style="font-size:12px;color:var(--muted);margin-bottom:6px">WhatsApp &gt; Linked devices &gt; Link a device &gt; Link with phone number instead</div>
    <div id="codeValue" class="code"></div>
  </div>
  <div id="msg" class="msg"></div>
  <ul id="list"></ul>
</main>
<script>
const $ = (id) => document.getElementById(id);
const KEY = 'whiteMdTokens';
const tokens = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const headers = () => { const h = { 'Content-Type': 'application/json' }; const s = $('secret').value.trim(); if (s) h['X-Pair-Secret'] = s; return h; };
const setMsg = (text, err) => { $('msg').textContent = text || ''; $('msg').className = err ? 'msg err' : 'msg'; };

async function refresh() {
  try {
    const info = await (await fetch('/api/sessions')).json();
    if (info.requiresSecret) $('secretWrap').classList.remove('hidden');
    $('count').textContent = info.count + ' linked now.';
    const mine = await (await fetch('/api/sessions/mine', { method: 'POST', headers: headers(), body: JSON.stringify({ tokens: tokens() }) })).json();
    const list = $('list');
    list.textContent = '';
    for (const s of mine.sessions || []) {
      const li = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = '+' + s.phone + ' — ';
      const state = document.createElement('span');
      state.textContent = s.connected ? 'online' : 'waiting for the code';
      state.className = s.connected ? 'on' : 'off';
      label.appendChild(state);
      const del = document.createElement('button');
      del.className = 'small';
      del.textContent = 'Remove';
      del.onclick = async () => {
        if (!confirm('Unlink +' + s.phone + '?')) return;
        await fetch('/api/sessions/' + s.phone, { method: 'DELETE', headers: { ...headers(), 'X-Delete-Token': s.token } });
        localStorage.setItem(KEY, JSON.stringify(tokens().filter((t) => t !== s.token)));
        refresh();
      };
      li.appendChild(label); li.appendChild(del); list.appendChild(li);
    }
  } catch { /* the page keeps working; the next refresh retries */ }
}

$('pairBtn').onclick = async () => {
  const phone = $('phone').value.replace(/[^0-9]/g, '');
  if (phone.length < 7 || phone.startsWith('0')) return setMsg('Enter the full number starting with the country code, not 0.', true);
  $('pairBtn').disabled = true;
  $('codeBox').classList.add('hidden');
  setMsg('Asking WhatsApp for a code. This can take up to a minute…');
  try {
    const r = await fetch('/api/sessions', { method: 'POST', headers: headers(), body: JSON.stringify({ phone }) });
    const d = await r.json();
    if (!d.ok && d.reason === 'duplicate') {
      if (!confirm('+' + phone + ' is already paired. Delete that session and pair again?')) return setMsg(d.error, true);
      await fetch('/api/sessions/' + phone, { method: 'DELETE', headers: headers() });
      setMsg('Old session deleted. Tap Pair again in a few seconds.');
      refresh();
      return;
    }
    if (!d.ok) return setMsg(d.error || 'Pairing failed.', true);
    if (d.token) localStorage.setItem(KEY, JSON.stringify([...new Set([...tokens(), d.token])]));
    $('codeValue').textContent = d.code;
    $('codeBox').classList.remove('hidden');
    setMsg('Type this code on your phone within 2 minutes.');
    refresh();
  } catch { setMsg('Could not reach the bot.', true); }
  finally { $('pairBtn').disabled = false; }
};

refresh();
setInterval(refresh, 5000);
</script>
</body>
</html>`
}

module.exports = { managerPairingPage }
