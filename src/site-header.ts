/**
 * The top bar's menu and search keys, on every page.
 * Markup: src/lib/site-header.ts. Styles: src/styles/site-header.css.
 */
const byId = (id: string) => document.getElementById(id) as HTMLElement;

const bar = byId("site-bar");
const nav = byId("site-nav");
const menu = byId("site-menu");
const search = byId("site-search");

function toggleMenu(open: boolean): void {
  nav.classList.toggle("open", open);
  menu.setAttribute("aria-expanded", String(open));
}
const isOpen = () => nav.classList.contains("open");

menu.addEventListener("click", () => toggleMenu(!isOpen()));
document.addEventListener("click", (e) => {
  const target = e.target as Element;
  if (isOpen() && (!bar.contains(target) || target.closest("a"))) toggleMenu(false);
});
// Coming back with the browser's Back button can restore the page with its menu open.
window.addEventListener("pageshow", (e) => {
  if (e.persisted) toggleMenu(false);
});
// Tabbing on past the last link, or widening the window until the links fit, leaves the menu behind.
nav.addEventListener("focusout", (e) => {
  const to = e.relatedTarget as Node | null;
  if (to && to !== menu && !nav.contains(to)) toggleMenu(false);
});
window.matchMedia("(max-width: 1080px)").addEventListener("change", () => toggleMenu(false));

/** The library's search box, which other pages don't have. */
const searchBox = () => document.querySelector<HTMLInputElement>("input#q");

search.addEventListener("click", (e) => {
  const box = searchBox();
  if (!box || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  box.focus();
});
// Arriving from another page's Search button. The hash goes, so a reload doesn't jump back to the box.
if (location.hash === "#q" && searchBox()) {
  history.replaceState(history.state, "", location.pathname + location.search);
  searchBox()?.focus();
}

// Captured, so that Escape closes an open menu before it clears a search or a picked technique.
document.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "Escape" && isOpen()) {
      e.stopPropagation();
      toggleMenu(false);
      menu.focus();
      return;
    }
    // Cmd/Ctrl+K goes to the library's search from any page. A lone "/" does so only in the library,
    // because anywhere else a stray key would leave the page.
    const commandK = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k";
    const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (!commandK && !slash) return;
    const from = document.activeElement as HTMLElement | null;
    const typing = !!from && (/^(INPUT|SELECT|TEXTAREA)$/.test(from.tagName) || from.isContentEditable);
    // Typing "/" is typing. Cmd/Ctrl+K from a box on another page would leave what's in it.
    if (searchBox() ? slash && typing : slash || typing) return;
    e.preventDefault();
    if (!document.querySelector("dialog[open]")) search.click();
  },
  true,
);
