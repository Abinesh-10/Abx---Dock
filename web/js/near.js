// "Bring it close", and the phone-only settings that go with a dock: how long the screen stays lit, and the PC as a
// second screen. Hold the phone against the PC and both light up, then the phone offers to send what you came with.
import { $, native, on, send, toast, buzz, S } from './core.js';
import { sendClip } from './clip.js';

const has = !!native?.nearState;                      // an older app has none of this
const group = $('#grpLink');
group.hidden = !has;

const SAY = {
  off: 'Off. Hold the phone against the PC to greet it and send things across',
  ask: 'Needs one permission: allow “Nearby devices” when Android asks',
  bluetooth: 'Turn Bluetooth on (on the phone and the PC)',
  unsupported: 'This device can’t send the Bluetooth hello',
  on: 'On. Hold the phone against the PC while AbxDock is open',
  anywhere: 'On. Hold the phone against the PC, here or in any other app, and it offers your newest photo',
  pcoff: 'Bluetooth is off on the PC, so the phone can’t hear it. Turn it on there',
};
let pcOff = false;                                     // the PC says its own Bluetooth is switched off
// Tells the PC how this phone does it: listening for the PC's hello itself ("hear", Android 12 and later), or saying
// its own hello for the PC to listen for (then the PC learns which hello is this phone's, so only paired phones count).
const mode = () => native.nearMode?.() || 'say';
function tell() {
  if (!has) return;
  const live = native.nearState() === 'on', hear = live && mode() === 'hear';
  send({ t: 'near-id', id: live && !hear ? native.nearId() : '', hear });
}
function paint() {
  const state = native.nearState();
  $('#nearSw').classList.toggle('on', state !== 'off');
  $('#nearSub').textContent = state === 'on' && mode() === 'hear' ? (pcOff ? SAY.pcoff : SAY.anywhere) : SAY[state] || SAY.off;
}
function paintScreen() {
  const mode = native.screenMode();
  document.querySelectorAll('#segScreen button').forEach((b) => b.classList.toggle('on', b.dataset.v === mode));
}

if (has) {
  paint(); paintScreen();
  $('#nearSw').onclick = () => {
    buzz(8);
    native.setNear(native.nearState() === 'off' || native.nearState() === 'ask');
    setTimeout(() => { paint(); tell(); }, 400);
  };
  window.onNearAllowed = () => setTimeout(() => { paint(); tell(); }, 400);
  $('#segScreen').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    buzz(6); native.setScreenMode(b.dataset.v); setTimeout(paintScreen, 150);
  };
  $('#spaceBtn').onclick = () => {
    buzz(10);
    if (!native.openSpacedesk()) toast('Install “spacedesk” from the Play Store first', 3600);
  };
  on('link', (up) => { if (up) tell(); });
  // listening: the PC says which hello is its own and how strong is close; the phone says when it arrives close
  on('near-cfg', (m) => { native.nearConfig?.(String(m.pc || ''), m.close | 0); pcOff = !!m.pcOff; paint(); });
  on('near-cal', () => { if (native.nearCalibrate) native.nearCalibrate(); else send({ t: 'near-cal', v: [] }); });
  window.onNearHit = (level) => send({ t: 'near-hit', rssi: level });
  window.onNearCal = (v) => send({ t: 'near-cal', v });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { paint(); tell(); } });
}

// ---- the greeting ----
let sheet = null, shut = 0;
function close() { clearTimeout(shut); sheet?.classList.remove('in'); setTimeout(() => { if (sheet && !sheet.classList.contains('in')) sheet.hidden = true; }, 400); }
function greet(pc) {
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.className = 'drop-sheet';
    sheet.hidden = true;
    sheet.innerHTML = '<div class="ds-card"><span class="ds-ic"><i class="ph ph-laptop"></i></span><b></b><small>Connected up close</small>'
      + '<div class="ds-acts"><button data-do="files"><i class="ph-fill ph-paper-plane-tilt"></i>Send files</button><button data-do="photo"><i class="ph-fill ph-image"></i>Newest photo</button></div>'
      + '<button class="ds-x" data-do="close">Done</button></div>';
    document.body.appendChild(sheet);
    sheet.addEventListener('pointerdown', (e) => e.stopPropagation());
    sheet.addEventListener('click', (e) => {
      const what = e.target.closest('[data-do]')?.dataset.do || (e.target === sheet ? 'close' : '');
      if (!what) return;
      buzz(8);
      if (what === 'files') native?.sendToPc?.();
      if (what === 'photo') { if (native?.sendNewestPhoto) { if (!native.sendNewestPhoto()) toast('No photos to send yet', 2600); } else sendClip(); }
      close();
    });
  }
  sheet.querySelector('b').textContent = pc || S.host || 'Your PC';
  sheet.hidden = false;
  requestAnimationFrame(() => requestAnimationFrame(() => sheet.classList.add('in')));
  clearTimeout(shut); shut = setTimeout(close, 12000);
}
on('near', (m) => {
  native?.dropFx?.();                                  // the ripple of light, drawn by the app over this whole screen
  setTimeout(() => greet(m.pc), 450);                  // the card arrives as the wave passes the middle
});
