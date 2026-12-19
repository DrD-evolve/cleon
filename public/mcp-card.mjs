// The card that lists an MCP server's tools, opened by hovering or focusing its name (a `.mcp-nm` button with data-tools="<server id>").
// One card element is shared by every binder. It is placed by cardPlace (knowledge-panel.mjs): under the name, or to its left when it would
// pass the window's right edge (class `flip`); its list scrolls (max-height). It closes on Esc, when the pointer leaves the name and the
// card, when the name loses focus, when the page scrolls or resizes, and when its name is drawn away.
import { esc } from '/view-lib.mjs';
import { mcpCardHtml, cardPlace } from '/knowledge-panel.mjs';

let card = null, anchor = null, timer = 0;
const LEAVE_MS = 150; // time to move the pointer from the name onto the card
function close() {
  clearTimeout(timer);
  if (!card || card.hidden) return;
  card.hidden = true;
  anchor?.removeAttribute('aria-describedby');
  anchor = null;
}
const later = () => { clearTimeout(timer); timer = setTimeout(close, LEAVE_MS); };
function make() {
  card = Object.assign(document.createElement('div'), { id: 'mcp-card', className: 'mcp-card', hidden: true });
  card.setAttribute('role', 'tooltip');
  card.addEventListener('mouseenter', () => clearTimeout(timer));
  card.addEventListener('mouseleave', later);
  document.body.append(card);
  // Capture, so Esc closes only the card when one is open, not also the panel's own Esc.
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && anchor) { e.stopPropagation(); close(); } }, true);
  addEventListener('resize', close);
  addEventListener('scroll', e => { if (!card.contains(e.target)) close(); }, true); // not the card's own list scrolling
}
function open(el, found) {
  clearTimeout(timer);
  if (anchor === el && !card.hidden) return;
  close();
  card.innerHTML = mcpCardHtml(esc, found.name, found.info, found.name);
  card.className = 'mcp-card';
  card.style.left = '0px'; card.style.top = '0px';
  card.hidden = false;
  const r = card.getBoundingClientRect(), at = cardPlace(el.getBoundingClientRect(), { w: r.width, h: r.height }, { w: innerWidth, h: innerHeight });
  card.style.left = `${at.left}px`; card.style.top = `${at.top}px`;
  card.classList.toggle('flip', at.flip);
  el.setAttribute('aria-describedby', card.id);
  anchor = el;
}
// Bind `root`: lookup(id) gives { name, info } for a server id (info: its /api/mcp tools entry or null), or null for an unknown one.
export function attachMcpCard(root, lookup) {
  if (!card) make();
  const nameOf = e => e.target.closest?.('.mcp-nm');
  const show = e => { const el = nameOf(e), found = el && lookup(el.dataset.tools); if (found) open(el, found); };
  root.addEventListener('mouseover', show);
  root.addEventListener('focusin', show);
  root.addEventListener('mouseout', e => { if (nameOf(e) && !card.contains(e.relatedTarget) && e.relatedTarget?.closest?.('.mcp-nm') !== nameOf(e)) later(); });
  root.addEventListener('focusout', e => { if (nameOf(e)) close(); });
  new MutationObserver(() => { if (anchor && !anchor.isConnected) close(); }).observe(root, { childList: true, subtree: true });
}
