// The island's pictures are emoji, not line icons. The markup and the scripts keep naming an icon (class "ph-<name>");
// this turns each into the emoji for that name, and does it again whenever a script changes the name. Emoji are drawn by
// the system's emoji font, so on a PC with an Apple emoji font installed they look like iOS's.
(() => {
  const TEXT = { x: '✕', 'caret-left': '‹', 'caret-right': '›', 'arrow-up': '↑', 'arrow-down': '↓', check: '✓' };
  const EMOJI = {
    'bell-simple': '🔔', bell: '🔔', 'bell-ringing': '🔔', 'bell-simple-slash': '🔕', lightning: '⚡',
    phone: '📞', 'phone-disconnect': '📵', 'device-mobile': '📱', file: '📄', 'video-camera': '🎥', 'link-simple': '🔗',
    'calendar-blank': '🗓️', 'calendar-dots': '📆', 'calendar-check': '🗓️', 'calendar-x': '⚠️', tray: '📥', 'tray-arrow-down': '📥',
    'music-note': '🎵', 'music-notes': '🎵', 'music-notes-simple': '🎵',
    'house-simple': '🏠', headphones: '🎧', 'check-circle': '✅', 'qr-code': '📲', plus: '➕', 'gear-six': '⚙️', export: '📤',
    'clipboard-text': '📋', 'speaker-x': '🔇', 'speaker-low': '🔈', 'speaker-none': '🔉', 'speaker-high': '🔊',
    'sun-dim': '🔅', sun: '🔆', camera: '📸', signature: '✍️', 'paper-plane-tilt': '📨', usb: '🔌', 'rocket-launch': '🚀',
    'lock-simple': '🔒', 'lock-simple-open': '🔓', image: '🖼️', info: 'ℹ️',
  };
  // the transport buttons are drawn, not emoji: iOS's own player controls are plain solid shapes
  const SHAPES = {
    play: '<path d="M7.5 4.6v14.8a.9.9 0 0 0 1.4.75l11.3-7.4a.9.9 0 0 0 0-1.5L8.9 3.85a.9.9 0 0 0-1.4.75z"/>',
    pause: '<rect x="5.6" y="4" width="4.4" height="16" rx="1.5"/><rect x="14" y="4" width="4.4" height="16" rx="1.5"/>',
    rewind: '<path d="M11.4 12.1 19.6 6.5a.8.8 0 0 1 1.25.66v9.66a.8.8 0 0 1-1.25.66zM2.6 12.1 10.8 6.5a.8.8 0 0 1 1.25.66v9.66a.8.8 0 0 1-1.25.66L2.6 13.3a.7.7 0 0 1 0-1.2z"/>',
    'fast-forward': '<path d="M12.6 12.1 4.4 6.5a.8.8 0 0 0-1.25.66v9.66a.8.8 0 0 0 1.25.66zM21.4 12.1 13.2 6.5a.8.8 0 0 0-1.25.66v9.66a.8.8 0 0 0 1.25.66l8.2-5.62a.7.7 0 0 0 0-1.2z"/>',
  };
  const NAME = /(?:^|\s)ph-(?!fill\b|bold\b)([a-z0-9-]+)/;
  function one(el) {
    const m = NAME.exec(el.getAttribute('class') || '');
    if (!m) return;
    const name = m[1], glyph = TEXT[name] || EMOJI[name], shape = SHAPES[name];
    if (!glyph && !shape) return;
    el.className = (el.className.replace(/(?:^|\s)ph(?:-fill|-bold)?(?=\s|$)|(?:^|\s)ph-[a-z0-9-]+/g, ' ').trim() + (shape ? ' em shape' : TEXT[name] ? ' em txt' : ' em')).trim();
    el.dataset.ph = name;
    if (shape) el.innerHTML = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true">' + shape + '</svg>';
    else if (el.textContent !== glyph) el.textContent = glyph;
  }
  const sweep = (root) => root.querySelectorAll?.('[class*="ph-"]').forEach(one);
  new MutationObserver((list) => {
    for (const r of list) {
      if (r.type === 'attributes') one(r.target);
      else r.addedNodes.forEach((n) => { if (n.nodeType === 1) { one(n); sweep(n); } });
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  sweep(document);
})();
