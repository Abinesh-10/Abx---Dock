// The island's pictures are iPhone emoji (images in ./emoji, 64 px). The markup and the scripts keep naming an icon
// (class "ph-<name>"); this swaps each one that has an emoji for its picture, and does it again whenever a script changes
// the name. Plain interface marks (close, plus, arrows, the player's controls) stay as line icons.
(() => {
  const E = {
    'bell-simple': '1f514', bell: '1f514', 'bell-ringing': '1f514', 'bell-simple-slash': '1f514', lightning: '26a1',
    phone: '1f4de', 'phone-disconnect': '1f4f5', 'device-mobile': '1f4f1', file: '1f4c4', 'video-camera': '1f3a5',
    'calendar-blank': '1f5d3', 'calendar-dots': '1f4c6', 'calendar-check': '1f4c5', 'calendar-x': '26a0',
    tray: '1f4e5', 'tray-arrow-down': '1f4e5', 'music-note': '1f3b5', 'music-notes': '1f3b5', 'music-notes-simple': '1f3b5',
    'house-simple': '1f3e0', headphones: '1f3a7', 'check-circle': '2705', 'qr-code': '1f4f2', 'gear-six': '2699',
    'clipboard-text': '1f4cb', 'speaker-x': '1f507', 'speaker-low': '1f508', 'speaker-none': '1f509', 'speaker-high': '1f50a',
    'sun-dim': '1f505', sun: '1f506', camera: '1f4f8', signature: '270d', 'paper-plane-tilt': '1f4e8', usb: '1f50c',
    'rocket-launch': '1f680', 'lock-simple': '1f512', 'lock-simple-open': '1f513', image: '1f5bc', info: '2139',
    'squares-four': '1f4f2',
  };
  const NAME = /(?:^|\s)ph-(?!fill\b|bold\b)([a-z0-9-]+)/;
  function one(el) {
    const m = NAME.exec(el.getAttribute('class') || '');
    const code = m && E[m[1]];
    if (!code) return;
    el.className = (el.className.replace(/(?:^|\s)ph(?:-fill|-bold)?(?=\s|$)|(?:^|\s)ph-[a-z0-9-]+/g, ' ').trim() + ' em').trim();
    el.dataset.ph = m[1];
    el.innerHTML = '<img src="emoji/' + code + '.png" alt="" draggable="false">';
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
