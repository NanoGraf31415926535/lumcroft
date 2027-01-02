// Fanbase tab: one fanbase per author. The author creates or edits the name,
// short description and public address. The public page lives at /f/<slug>.
// The Worker and Postgres decide whether the account is an author and whether
// a fanbase already exists; this tab only shows the answer.

import { funbaseMine, saveFanbase, type FanbaseMine } from "./api";
import { button, card, el, emptyState, errorState, field, link, loadingState, say } from "./dom";
import type { StudioActions } from "./types";

function fanbaseBody(actions: StudioActions, host: HTMLElement, data: FanbaseMine, message: HTMLElement): void {
  const existing = data.fanbase;
  const publicUrl = existing ? `/f/${encodeURIComponent(existing.slug)}` : "";
  const { wrap, body } = card(
    existing ? "Your fanbase" : "Create your fanbase",
    existing
      ? "Readers can read your fanbase and posts at its public page. Only you can post there; readers comment."
      : "One fanbase per author. Readers can follow your posts and talk in the comments.",
  );
  const grid = el("div", "studio-form-grid");
  const name = el("input", "studio-input");
  name.type = "text";
  name.maxLength = 80;
  name.value = existing?.name ?? "";
  name.placeholder = "Your fanbase name";
  const slug = el("input", "studio-input");
  slug.type = "text";
  slug.maxLength = 40;
  slug.value = existing?.slug ?? "";
  slug.placeholder = "your-fanbase";
  const description = el("textarea", "studio-textarea");
  description.maxLength = 300;
  description.rows = 3;
  description.value = existing?.description ?? "";
  description.placeholder = "A short description for readers.";
  const descField = field("Short description", description, "Up to 300 characters. Shown under the fanbase name.");
  descField.classList.add("is-full");
  grid.append(field("Name", name), field("Public address", slug, `Public page: /f/${slug.value || "your-fanbase"}`), descField);
  body.append(grid);

  const row = el("div", "studio-actions-row");
  const save = button(existing ? "Save fanbase" : "Create fanbase", "is-primary");
  save.addEventListener("click", () => {
    save.disabled = true;
    save.textContent = "Saving…";
    void saveFanbase({
      ...(existing ? { id: existing.id } : {}),
      name: name.value,
      description: description.value,
      slug: slug.value,
    })
      .then(async () => {
        say(message, existing ? "Fanbase saved." : "Fanbase created.");
        await load(actions, host);
      })
      .catch((error: unknown) => {
        save.disabled = false;
        save.textContent = existing ? "Save fanbase" : "Create fanbase";
        say(message, error instanceof Error ? error.message : "The fanbase could not be saved. Try again.", true);
      });
  });
  row.append(save);
  if (existing) row.append(link("Open public page", publicUrl, "is-quiet"));
  body.append(row);
  if (existing) {
    body.append(
      el(
        "p",
        "studio-note",
        "Author posts, comments, reactions, reports, bans and the review queue are on the public page. Open it to write a post or moderate.",
      ),
    );
  }
  host.append(wrap);
}

async function load(actions: StudioActions, host: HTMLElement): Promise<void> {
  host.replaceChildren(loadingState("your fanbase"));
  try {
    const data = await funbaseMine();
    host.replaceChildren();
    const head = el("div", "studio-intro");
    const words = el("div");
    words.append(
      el("h2", "studio-heading", "Fanbase"),
      el("p", "studio-lead", "Your own reader community: you post, readers comment. One fanbase per author."),
    );
    head.append(words);
    host.append(head);
    const message = el("p", "studio-message");
    message.hidden = true;
    host.append(message);
    if (!data.author && !data.is_publisher) {
      host.append(
        emptyState(
          "Fanbase is for authors",
          "Only author accounts can create a fanbase. Create or switch to a publisher account to open Author Studio.",
          link("Publish on Lumcroft", "/publisher.html", "is-primary"),
        ),
      );
      return;
    }
    if (!data.author && !data.fanbase) {
      host.append(
        emptyState(
          "Set up your author profile first",
          "A fanbase belongs to your public author page. Save your author name and address in Settings, then come back here.",
          button("Open Settings", "is-primary", () => void actions.go("settings")),
        ),
      );
      return;
    }
    fanbaseBody(actions, host, data, message);
  } catch (error) {
    host.replaceChildren(
      errorState(error instanceof Error ? error.message : "Your fanbase could not be loaded. Try again.", () => {
        void load(actions, host);
      }),
    );
  }
}

export function renderFanbase(actions: StudioActions): HTMLElement {
  const host = el("div", "studio-section");
  void load(actions, host);
  return host;
}
