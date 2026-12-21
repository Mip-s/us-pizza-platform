// Shared by every app (hub, uptime, review, maintenance, grn, exception): copied into each app's src/ by
// scripts/sync-shared.mjs. Edit this file, never the copies.
//
// Small keyboard + scrolling helpers (21/12/2026, mip asked for "ctrl+f and more"). Plain DOM, no React,
// so one call in each app's entry file turns them on everywhere:
//   Ctrl+F (Cmd+F on Mac) or /   jump to the page's search box and select what's in it.
//                                Press Ctrl+F again while in the search box for the browser's own Find.
//   Esc in a search box          clears it; Esc again leaves the box.
//   Back to top button           a small round ↑ at the bottom right once you've scrolled down a long list.
// Nothing new is shown on screen until it's needed (mip prefers an uncluttered page).

const isEditable = (el) =>
  !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(el.type)));

const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.disabled;

// The search box to jump to: inside an open dialog if there is one, otherwise the first visible one
// that is on screen (a page with two lists, e.g. hub Users, gets the one you're looking at).
export function findSearchBox(doc = document) {
  const dialogs = [...doc.querySelectorAll('[aria-modal="true"], dialog[open]')].filter(visible);
  const scope = dialogs[dialogs.length - 1] || doc;
  const boxes = [...scope.querySelectorAll('input[type="search"]')].filter(visible);
  if (!boxes.length) return null;
  const h = doc.defaultView?.innerHeight || 0;
  return (
    boxes.find((b) => {
      const r = b.getBoundingClientRect();
      return r.bottom > 0 && r.top < h;
    }) || boxes[0]
  );
}

// Set a React-controlled input's value so React's onChange runs (a plain .value = '' is ignored by React).
function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export function onShortcutKey(e) {
  if (e.defaultPrevented || e.isComposing) return;
  const target = e.target;
  const mod = e.ctrlKey || e.metaKey;

  // Esc inside a search box: clear, then leave
  if (e.key === 'Escape' && target?.tagName === 'INPUT' && target.type === 'search') {
    e.preventDefault();
    if (target.value) setInputValue(target, '');
    else target.blur();
    return;
  }

  const isFind = mod && !e.altKey && !e.shiftKey && (e.key === 'f' || e.key === 'F');
  const isSlash = e.key === '/' && !mod && !e.altKey;
  if (!isFind && !isSlash) return;
  if (isEditable(target)) return; // typing somewhere (or already in the search box): leave the key alone
  const box = findSearchBox(target?.ownerDocument || document);
  if (!box) return; // no search on this page: the browser's own Find opens as usual
  e.preventDefault();
  box.focus({ preventScroll: true });
  box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  box.select();
}

// ---------- Back to top ----------
function backToTopButton(doc) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'back-to-top';
  btn.textContent = '↑';
  btn.title = 'Back to top';
  btn.setAttribute('aria-label', 'Back to top');
  // Inline styles (CSP allows them) so no app needs a stylesheet change.
  Object.assign(btn.style, {
    position: 'fixed',
    right: 'max(16px, env(safe-area-inset-right))',
    bottom: 'max(16px, env(safe-area-inset-bottom))',
    zIndex: '40',
    width: '44px',
    height: '44px',
    borderRadius: '999px',
    border: '1px solid #dbe3f0',
    background: '#ffffffee',
    color: '#203a64',
    fontSize: '20px',
    fontWeight: '800',
    lineHeight: '1',
    cursor: 'pointer',
    boxShadow: '0 8px 22px #203a6426',
    opacity: '0',
    pointerEvents: 'none',
    transform: 'translateY(8px)',
    transition: 'opacity .2s ease, transform .2s ease',
  });
  btn.addEventListener('click', () => {
    const smooth = !doc.defaultView.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    doc.defaultView.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
  });
  return btn;
}

let installed = false;
export function installShortcuts(win = window) {
  if (installed || !win?.document) return;
  installed = true;
  const doc = win.document;
  doc.addEventListener('keydown', onShortcutKey);

  const btn = backToTopButton(doc);
  doc.body.appendChild(btn);
  let shown = false;
  const update = () => {
    // Show after about one and a half screens of scrolling
    const show = win.scrollY > win.innerHeight * 1.5;
    if (show === shown) return;
    shown = show;
    btn.style.opacity = show ? '1' : '0';
    btn.style.pointerEvents = show ? 'auto' : 'none';
    btn.style.transform = show ? 'translateY(0)' : 'translateY(8px)';
    btn.tabIndex = show ? 0 : -1;
    btn.setAttribute('aria-hidden', show ? 'false' : 'true');
  };
  btn.tabIndex = -1;
  btn.setAttribute('aria-hidden', 'true');
  win.addEventListener('scroll', update, { passive: true });
  win.addEventListener('resize', update, { passive: true });
  update();
}
