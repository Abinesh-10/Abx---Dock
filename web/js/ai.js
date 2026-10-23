// AI: chat with a model running on the PC (Ollama) — private, no API cost — that can also act on the PC.
// Replies stream in word by word; PC actions show as small chips. The mic uses Android's own speech recogniser.
import { $, S, api, buzz, native } from './core.js';

const thread = $('#aiThread'), input = $('#aiIn'), form = $('#aiForm'), state = $('#aiState'), mic = $('#aiMic');
const history = [];
let busy = false, ctl = null;
const clearBtn = $('#aiClear');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function startAi() {
  try {
    const s = await (await api('ai')).json();
    if (s.mode === 'cloud') { state.textContent = s.cloud ? 'Cloud · Claude' : 'Add a Claude key in AbxHub'; state.classList.toggle('bad', !s.cloud); }
    else if (!s.installed) { state.textContent = 'Ollama isn’t installed on the PC'; state.classList.add('bad'); }
    else { state.textContent = s.up && s.models.length ? 'On this PC · ' + s.models[0] : 'On this PC · starts when you ask'; state.classList.remove('bad'); }
  } catch { state.textContent = 'Can’t reach the PC'; }
  if (!history.length) suggest();
  clearBtn.hidden = !history.length;
}

// Clear chat: stops anything still being written, forgets the conversation, back to the suggestions.
clearBtn.onclick = () => {
  buzz(10);
  if (ctl) ctl.abort();
  history.length = 0; busy = false;
  clearBtn.hidden = true;
  suggest();
};

function suggest() {
  thread.innerHTML = `<div class="ai-hello"><b>Ask anything, or tell your PC what to do.</b><span>Starts on your PC only when you ask, then stops. Or use the cloud assistant.</span>
    <div class="ai-chips">${['Set refresh rate to 60 Hz', 'Switch to dark mode', 'Brightness 40', 'How’s my PC doing?', 'Open VS Code', 'Set volume to 30', 'What’s playing?', 'Lock my PC']
      .map((s) => `<button class="key">${s}</button>`).join('')}</div></div>`;
  thread.querySelectorAll('.ai-chips .key').forEach((b) => (b.onclick = () => ask(b.textContent)));
}

function bubble(role, html) {
  if (thread.querySelector('.ai-hello')) thread.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'ai-msg ' + role;
  el.innerHTML = html;
  thread.appendChild(el);
  thread.scrollTop = thread.scrollHeight;
  return el;
}

async function ask(text) {
  text = text.trim();
  if (!text || busy) return;
  busy = true; buzz(8);
  clearBtn.hidden = false;
  input.value = '';
  history.push({ role: 'user', content: text });
  bubble('me', esc(text));
  const out = bubble('ai', '<span class="ai-typing"><i></i><i></i><i></i></span>');
  let said = '', acts = '', note = '';
  try {
    ctl = new AbortController();
    const r = await fetch('/api/ai/chat', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-token': S.token }, body: JSON.stringify({ messages: history }) });
    const rd = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await rd.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line) continue;
        const m = JSON.parse(line);
        if (m.t === 'text') said += m.s;
        if (m.t === 'act') { acts += `<span class="ai-act"><i class="ph ph-check"></i>${esc(m.s)}</span>`; buzz(12); }
        if (m.t === 'error') said = m.s;
        if (m.t === 'model') state.textContent = (m.s === 'Claude' ? 'Cloud · ' : 'On this PC · ') + m.s;
        if (m.t === 'note') note = m.s;
        out.innerHTML = (acts ? `<div class="ai-acts">${acts}</div>` : '') + (said ? `<p>${esc(said.trim()).replace(/\n/g, '<br>')}</p>` : `<span class="ai-typing"><i></i><i></i><i></i></span>${note ? `<small class="ai-note">${esc(note)}</small>` : ''}`);
        thread.scrollTop = thread.scrollHeight;
      }
    }
  } catch (e) {
    if (e?.name === 'AbortError') return;                         // cleared while it was answering
    said = said || 'Couldn’t reach the PC.'; out.innerHTML = `<p>${esc(said)}</p>`;
  }
  history.push({ role: 'assistant', content: said });
  busy = false;
}

form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });

// ---- voice: Android's speech recogniser, through the app ----
if (native?.listen) {
  mic.hidden = false;
  mic.onclick = () => { buzz(10); mic.classList.add('on'); native.listen(); };
  window.onSpeech = (r) => {
    if (r.partial != null) { input.value = r.partial; return; }
    mic.classList.remove('on');
    if (r.text) ask(r.text);
    else if (r.error) input.placeholder = r.error;
  };
}
