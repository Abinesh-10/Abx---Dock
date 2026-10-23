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
    if (!s.ready) { state.textContent = s.setup ? 'Setting up on the PC…' : 'Set up in AbxHub → Settings → Assistant'; state.classList.add('bad'); }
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
  thread.innerHTML = `<div class="ai-hello"><b>Ask anything, or tell your PC what to do.</b><span>Starts on your PC only when you ask, then stops. No account or key needed.</span>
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
        if (m.t === 'model') state.textContent = 'On this PC · ' + m.s;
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

// ---- calls: talk to the assistant out loud, or answer it when it calls (the app speaks and listens; the PC thinks) ----
const callUi = $('#callUi'), callState = $('#callState'), callCap = $('#callCap'), callOrb = $('#callOrb');
const callBtn = $('#aiCall');
let calling = false, cHist = [], cStream = false, cDone = false, cDeaf = 0, cCtl = null;

const t0 = { at: 0 };
const dg = (m) => api('diag', { call: m, ms: t0.at ? Math.round(performance.now() - t0.at) : 0 }).catch(() => {});   // a trail on the PC, so a bad call can be read afterwards
const clean = (t) => t.replace(/\p{Extended_Pictographic}/gu, '').replace(/[*_`#>~]/g, '').replace(/\s+/g, ' ').trim();
const mood = (label, cls) => { callState.textContent = label; callOrb.className = 'orb ' + cls; };

function say(text) {
  const t = clean(text);
  if (!t) return false;
  cDone = false; dg('speak: ' + t.slice(0, 40)); native.speak(t); return true;
}
function listenNow() { if (!calling) return; mood('Listening', 'listen'); t0.at = performance.now(); dg('listen'); native.listen(); }

export function startCall(opening) {
  if (calling || !native?.speak || !native?.listen) return;
  calling = true; cHist = []; cDeaf = 0; cStream = false; cDone = false; dg('call start'); native.callAccepted?.();
  api('ai/warm', {}).catch(() => {});                      // load the model now, so the first answer isn't a cold start
  callUi.hidden = false; document.body.classList.add('in-call'); callCap.textContent = '';
  const first = opening || 'Hi, I’m here. What do you need?';
  cHist.push({ role: 'assistant', content: first });
  callCap.textContent = first; mood('Speaking', 'speak');
  if (!say(first)) listenNow();
}

export function endCall(note, hold) {
  if (!calling) return;
  calling = false; native.callEnded?.();
  try { native.stopSpeak(); } catch {}
  if (cCtl) cCtl.abort();
  mood(note || 'Call ended', '');
  setTimeout(() => { if (!calling) { callUi.hidden = true; document.body.classList.remove('in-call'); } }, hold || (note ? 1400 : 500));
}

window.onVoiceError = (msg) => { dg('voice-error: ' + msg); if (calling) { callCap.textContent = msg; endCall('No voice on this phone', 6000); } };
window.onSpokenDone = () => { dg('spoken-done'); cDone = true; if (calling && !cStream) listenNow(); };

function heard(r) {
  if (r.partial == null) dg('heard: ' + (r.text ?? ('error ' + r.code + ' ' + r.error)));
  if (r.partial != null) { callCap.textContent = r.partial; return; }
  if (r.error && /permission/i.test(r.error)) return endCall(r.error);
  const text = (r.text || '').trim();
  if (!text) { if (++cDeaf >= 3) return endCall('No one there. Call ended'); return listenNow(); }
  cDeaf = 0; callCap.textContent = text;
  if (text.split(/\s+/).length <= 6 && /\b(bye|goodbye|hang up|end (the )?call|that'?s all|that is all|stop)\b/i.test(text)) return endCall();
  reply(text);
}

async function reply(text) {
  mood('Thinking', 'think');
  cHist.push({ role: 'user', content: text });
  cStream = true; cDone = false;
  let said = '', pending = '', spoke = false;
  const flush = (all) => {
    let m;
    while ((m = pending.match(/^([\s\S]*?[.!?…]["')\]]?)(\s+|$)/)) && (all || m[0].length < pending.length)) {
      pending = pending.slice(m[0].length);
      if (say(m[1])) { spoke = true; mood('Speaking', 'speak'); }
    }
    if (all && pending.trim()) { if (say(pending)) { spoke = true; mood('Speaking', 'speak'); } pending = ''; }
  };
  try {
    cCtl = new AbortController();
    const r = await fetch('/api/ai/chat', { method: 'POST', signal: cCtl.signal, headers: { 'content-type': 'application/json', 'x-token': S.token }, body: JSON.stringify({ messages: cHist, voice: true }) });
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
        if (m.t === 'text') { if (!said) dg('first-token'); said += m.s; pending += m.s; flush(false); callCap.textContent = said.trim(); }
        if (m.t === 'act') buzz(12);
        if (m.t === 'error') { said = m.s; pending = m.s; callCap.textContent = m.s; }
      }
    }
  } catch (e) {
    if (e?.name === 'AbortError') return;
    said = said || 'I can’t reach your PC right now.'; pending += (spoke ? '' : said);
  }
  cStream = false;
  if (!calling) return;
  flush(true);
  cHist.push({ role: 'assistant', content: said });
  if (!spoke || cDone) listenNow();                      // nothing to say, or it has already finished saying it
}

if (native?.speak) {
  callBtn.hidden = false;
  callBtn.onclick = () => { buzz(10); startCall(''); };
  callUi.addEventListener('click', (e) => { if (e.target.closest('#callEnd')) { buzz(14); endCall(); } });
  // route what the recogniser hears: into the call while one is going, otherwise into the chat box as before
  const typed = window.onSpeech;
  window.onSpeech = (r) => { if (calling) heard(r); else typed?.(r); };
  // the assistant called and was answered: the app holds the message it has to say
  const takeCall = () => { const t = native.takeCall?.(); if (t != null && !calling) startCall(t); };
  window.onCall = takeCall;
  setTimeout(takeCall, 700);
}
