// Adds the Author Studio button to the Publisher page header and to the public
// Publish on Lumcroft page. The pages render after the API answers, so a small
// observer adds the link whenever the header or hero actions appear.

const STUDIO_URL = "/studio.html";

function addLinks(scope: ParentNode, selector: string, className: string): void {
  for (const host of Array.from(scope.querySelectorAll<HTMLElement>(selector))) {
    if (host.querySelector("[data-studio-link]")) continue;
    const link = document.createElement("a");
    link.href = STUDIO_URL;
    link.textContent = "Author Studio";
    link.className = className;
    link.setAttribute("data-studio-link", "1");
    host.append(link);
  }
}

function syncStudioLinks(): void {
  addLinks(document, ".publisher-public .hero-actions", "site-button quiet");
  addLinks(document, ".pub-controls", "ctl-button pub-studio-link");
}

syncStudioLinks();
const observer = new MutationObserver(() => {
  syncStudioLinks();
});
observer.observe(document.documentElement, { childList: true, subtree: true });
