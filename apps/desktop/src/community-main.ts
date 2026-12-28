// Community page at `/community.html`.
//
// One simple page for the P5 community: the rules and consent, a shared
// reading list or book club link, the signed-in reader's profile, reading
// lists, book clubs, followed authors' updates, and (for an admin) the
// moderation queue with its audit trail. All text is written with textContent.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { signInHref } from "./post-signin";
import { mountFrame } from "./site/frame";
import { SITE } from "./site-info";
import { applyTheme, storedTheme } from "./theme";

interface CommunityRules {
  version: string;
  title: string;
  rules: string[];
  consent: string;
}

interface BookOption {
  id: string;
  title: string;
  author?: string;
}

interface ListEntry {
  id: string;
  slug: string;
  title: string;
  description: string;
  is_public: boolean;
  items_count?: number;
  share_url: string | null;
}

interface SharedItem {
  id: string;
  title: string;
  author?: string;
  note?: string;
  work_slug?: string | null;
}

interface ClubEntry {
  id: string;
  slug: string;
  name: string;
  description: string;
  is_public: boolean;
  is_owner?: boolean;
  is_member?: boolean;
  members_count?: number;
  join_code?: string | null;
  share_url?: string;
  current_book?: { id?: string; title?: string; work_slug?: string | null } | null;
  members?: { user_id: string; role: string; display_name: string }[];
}

interface UpdatePost {
  id: string;
  body: string;
  status?: string;
  author_slug?: string;
  author_name?: string;
  created_at?: string;
}

const root = document.querySelector<HTMLElement>("#app");
const params = new URLSearchParams(window.location.search);

let me: { id: string; is_admin: boolean; display_name: string | null } | null = null;
let rules: CommunityRules | null = null;
let books: BookOption[] = [];

await initLanguage();
applyTheme(storedTheme());
document.body.classList.add("site-doc");

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function note(text: string, isError = false): HTMLElement {
  const line = el("p", isError ? "public-review-note is-error" : "public-review-note", text);
  line.setAttribute("role", isError ? "alert" : "status");
  return line;
}

interface ApiAnswer {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
}

async function api(path: string, options: { method?: string; body?: unknown } = {}): Promise<ApiAnswer> {
  try {
    const hasBody = options.body !== undefined;
    const response = await fetch(`/api${path}`, {
      method: options.method ?? (hasBody ? "POST" : "GET"),
      credentials: "include",
      cache: "no-store",
      headers: {
        accept: "application/json",
        ...(hasBody ? { "content-type": "application/json" } : {}),
      },
      body: hasBody ? JSON.stringify(options.body) : undefined,
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: "Lumcroft cannot be reached. Check your connection and try again." } };
  }
}

function sectionBox(id: string): HTMLElement {
  const box = el("section", "site-section");
  box.id = id;
  return box;
}

function heading(text: string): HTMLElement {
  return el("h2", "site-section-title", text);
}

function subheading(text: string): HTMLElement {
  return el("h3", "public-review-heading", text);
}

function bookSelect(): HTMLSelectElement {
  const select = el("select", "public-review-select");
  if (books.length === 0) {
    const empty = el("option", "", "No books found in the store");
    empty.value = "";
    select.append(empty);
  }
  for (const book of books) {
    const option = el("option", "", `${book.title}${book.author ? ` · ${book.author}` : ""}`);
    option.value = book.id;
    select.append(option);
  }
  return select;
}

function linkButton(label: string, href: string): HTMLAnchorElement {
  const link = el("a", "site-button quiet", label);
  link.href = href;
  return link;
}

function labelledInput(labelText: string, input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): HTMLLabelElement {
  const label = el("label", "public-review-label", labelText);
  label.append(input);
  return label;
}

function textInput(placeholder: string, maxLength: number, value = ""): HTMLInputElement {
  const input = el("input", "public-review-select");
  input.type = "text";
  input.maxLength = maxLength;
  input.placeholder = placeholder;
  input.value = value;
  return input;
}

function textArea(placeholder: string, maxLength: number, rows = 3, value = ""): HTMLTextAreaElement {
  const area = el("textarea", "public-review-text");
  area.rows = rows;
  area.maxLength = maxLength;
  area.placeholder = placeholder;
  area.value = value;
  return area;
}

function checkRow(labelText: string, checked = false): { row: HTMLLabelElement; input: HTMLInputElement } {
  const label = el("label", "public-review-label");
  const input = el("input");
  input.type = "checkbox";
  input.checked = checked;
  label.append(input, ` ${labelText}`);
  return { row: label, input };
}

async function copyLink(target: string, messageBox: HTMLElement): Promise<void> {
  const absolute = new URL(target, window.location.origin).toString();
  try {
    await navigator.clipboard.writeText(absolute);
    messageBox.replaceChildren(note(`Link copied: ${absolute}`));
  } catch {
    messageBox.replaceChildren(note(`Copy this link: ${absolute}`));
  }
}

// ---------------------------------------------------------------------------
// Rules and consent
// ---------------------------------------------------------------------------

async function paintConsent(box: HTMLElement): Promise<void> {
  box.replaceChildren();
  if (!rules) return;
  if (!me) {
    const line = el("p", "site-section-line", "Sign in to accept the community rules and post. ");
    const link = el("a", "", "Sign in");
    link.href = signInHref({ next: "/community.html" });
    line.append(link);
    box.append(line);
    return;
  }
  const state = await api("/v1/community/consent");
  const accepted = state.ok && (state.data.consent as Record<string, unknown> | undefined)?.accepted === true;
  if (accepted) {
    box.append(note(`You have accepted the community rules (version ${rules.version}).`));
    return;
  }
  const { row, input } = checkRow("I have read and accept the community rules.");
  const button = el("button", "site-button", "Accept the rules");
  button.type = "button";
  const msg = el("div", "public-review-notes");
  button.addEventListener("click", () => {
    if (!input.checked) {
      msg.replaceChildren(note("Tick the box first.", true));
      return;
    }
    const run = async (): Promise<void> => {
      const answer = await api("/v1/community/consent", { body: { version: rules?.version ?? "" } });
      if (!answer.ok) {
        msg.replaceChildren(note(String(answer.data.error ?? "Your consent could not be saved."), true));
        return;
      }
      box.replaceChildren(note("Thank you. You accepted the community rules."));
    };
    void run();
  });
  box.append(row, button, msg);
}

async function renderRules(box: HTMLElement): Promise<void> {
  const answer = await api("/v1/community/rules");
  box.replaceChildren();
  box.append(heading("Community rules"));
  if (!answer.ok) {
    box.append(note("The community rules are not available right now.", true));
    return;
  }
  rules = answer.data.rules as CommunityRules;
  box.append(el("p", "site-section-line", rules.consent));
  const list = el("ul", "public-report-list");
  for (const rule of Array.isArray(rules.rules) ? rules.rules : []) {
    list.append(el("li", "", rule));
  }
  box.append(list);
  const consentBox = el("div", "community-consent");
  box.append(consentBox);
  await paintConsent(consentBox);
}

// ---------------------------------------------------------------------------
// Shared links: a reading list, a book club or a public reader profile
// ---------------------------------------------------------------------------

function paintSharedList(container: HTMLElement, list: Record<string, unknown>): void {
  const card = el("div", "community-card");
  const title = String(list.title ?? "Reading list");
  card.append(subheading(title));
  if (typeof list.description === "string" && list.description) {
    card.append(el("p", "site-section-line", list.description));
  }
  card.append(
    el(
      "p",
      "public-muted",
      `By ${String(list.owner_name ?? "A Lumcroft reader")} · ${list.is_public === true ? "Public list" : "Private list"}`,
    ),
  );
  const items = Array.isArray(list.items) ? (list.items as SharedItem[]) : [];
  if (items.length === 0) {
    card.append(el("p", "site-section-line", "This list has no books yet."));
  } else {
    const itemList = el("ul", "public-report-list");
    for (const item of items) {
      const row = el("li");
      if (item.work_slug) {
        const link = el("a", "", item.title);
        link.href = `/books/${encodeURIComponent(item.work_slug)}`;
        row.append(link);
      } else {
        row.append(el("strong", "", item.title));
      }
      if (item.author) row.append(` by ${item.author}`);
      if (item.note) row.append(` — ${item.note}`);
      itemList.append(row);
    }
    card.append(itemList);
  }
  if (list.is_public === true && typeof list.slug === "string") {
    const msg = el("div", "public-review-notes");
    const copy = el("button", "site-button quiet", "Copy share link");
    copy.type = "button";
    copy.addEventListener("click", () => {
      void copyLink(`/community.html?list=${encodeURIComponent(String(list.slug))}`, msg);
    });
    card.append(copy, msg);
  }
  container.append(card);
}

function paintClub(container: HTMLElement, club: ClubEntry, refresh: () => Promise<void>): void {
  const card = el("div", "community-card");
  card.append(subheading(club.name || "Book club"));
  if (club.description) card.append(el("p", "site-section-line", club.description));
  const facts = el("p", "public-muted");
  const count = Number(club.members_count ?? 0);
  facts.append(
    `${club.is_public ? "Public club" : "Private club"} · ${String(count)} ${count === 1 ? "member" : "members"}`,
  );
  if (club.join_code) facts.append(` · Join code: ${club.join_code}`);
  card.append(facts);

  const current = club.current_book;
  if (current && current.title) {
    const line = el("p", "site-section-line", "Current book: ");
    if (current.work_slug) {
      const link = el("a", "", current.title);
      link.href = `/books/${encodeURIComponent(current.work_slug)}`;
      line.append(link);
    } else {
      line.append(el("strong", "", current.title));
    }
    card.append(line);
  } else {
    card.append(el("p", "site-section-line", "No current book chosen yet."));
  }

  if (Array.isArray(club.members) && club.members.length > 0) {
    card.append(
      el(
        "p",
        "public-muted",
        `Members: ${club.members.map((member) => `${member.display_name}${member.role === "owner" ? " (owner)" : ""}`).join(", ")}`,
      ),
    );
  }

  const actions = el("div", "hero-actions");
  const msg = el("div", "public-review-notes");
  if (club.share_url && typeof club.slug === "string") {
    const copy = el("button", "site-button quiet", "Copy club link");
    copy.type = "button";
    copy.addEventListener("click", () => {
      void copyLink(club.share_url ?? `/community.html?club=${encodeURIComponent(club.slug)}`, msg);
    });
    actions.append(copy);
  }
  if (club.is_owner) {
    const toggle = el("button", "site-button quiet", club.is_public ? "Make private" : "Make public");
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const answer = await api("/v1/community/clubs", {
          body: {
            id: club.id,
            name: club.name,
            description: club.description,
            public: !club.is_public,
            current_book_id: club.current_book?.id ?? "",
          },
        });
        if (!answer.ok) {
          msg.replaceChildren(note(String(answer.data.error ?? "The club could not be saved."), true));
          return;
        }
        await refresh();
      };
      void run();
    });
    actions.append(toggle);
  }
  if (club.is_member && !club.is_owner) {
    const leave = el("button", "site-button quiet", "Leave club");
    leave.type = "button";
    leave.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const answer = await api(`/v1/community/clubs/shared/${encodeURIComponent(club.slug)}/leave`, { body: {} });
        if (!answer.ok) {
          msg.replaceChildren(note(String(answer.data.error ?? "The club could not be left."), true));
          return;
        }
        await refresh();
      };
      void run();
    });
    actions.append(leave);
  }
  if (!club.is_member && club.slug) {
    if (club.is_public) {
      const join = el("button", "site-button", "Join club");
      join.type = "button";
      join.addEventListener("click", () => {
        const run = async (): Promise<void> => {
          const answer = await api(`/v1/community/clubs/shared/${encodeURIComponent(club.slug)}/join`, { body: {} });
          if (!answer.ok) {
            msg.replaceChildren(note(String(answer.data.error ?? "The club could not be joined."), true));
            return;
          }
          await refresh();
        };
        void run();
      });
      actions.append(join);
    } else {
      const code = textInput("Join code", 40);
      const join = el("button", "site-button", "Join private club");
      join.type = "button";
      join.addEventListener("click", () => {
        const run = async (): Promise<void> => {
          const answer = await api(`/v1/community/clubs/shared/${encodeURIComponent(club.slug)}/join`, {
            body: { code: code.value },
          });
          if (!answer.ok) {
            msg.replaceChildren(note(String(answer.data.error ?? "The club could not be joined."), true));
            return;
          }
          await refresh();
        };
        void run();
      });
      actions.append(code, join);
    }
  }
  card.append(actions, msg);
  container.append(card);
}

async function renderShared(box: HTMLElement): Promise<void> {
  const listSlug = params.get("list");
  const clubSlug = params.get("club");
  const readerSlug = params.get("reader");
  if (!listSlug && !clubSlug && !readerSlug) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.append(heading("Shared with you"));

  const refreshShared = async (): Promise<void> => {
    box.replaceChildren(heading("Shared with you"));
    await fillShared();
  };

  const fillShared = async (): Promise<void> => {
    if (listSlug) {
      const answer = await api(`/v1/community/lists/shared/${encodeURIComponent(listSlug)}`);
      if (!answer.ok) {
        box.append(note("That reading list is private or does not exist.", true));
      } else {
        paintSharedList(box, (answer.data.list as Record<string, unknown>) ?? {});
      }
    }
    if (clubSlug) {
      const answer = await api(`/v1/community/clubs/shared/${encodeURIComponent(clubSlug)}`);
      if (answer.ok) {
        paintClub(box, (answer.data.club as ClubEntry) ?? ({} as ClubEntry), refreshShared);
      } else {
        const card = el("div", "community-card");
        card.append(subheading("Private book club"));
        card.append(
          el("p", "site-section-line", "This club is private or does not exist. If you have the join code from the owner, enter it here."),
        );
        if (me) {
          const code = textInput("Join code", 40);
          const join = el("button", "site-button", "Join club");
          join.type = "button";
          const msg = el("div", "public-review-notes");
          join.addEventListener("click", () => {
            const run = async (): Promise<void> => {
              const joined = await api(`/v1/community/clubs/shared/${encodeURIComponent(clubSlug)}/join`, {
                body: { code: code.value },
              });
              if (!joined.ok) {
                msg.replaceChildren(note(String(joined.data.error ?? "The club could not be joined."), true));
                return;
              }
              await refreshShared();
            };
            void run();
          });
          card.append(code, join, msg);
        } else {
          const link = linkButton("Sign in to join", signInHref({ next: `/community.html?club=${encodeURIComponent(clubSlug)}` }));
          card.append(link);
        }
        box.append(card);
      }
    }
    if (readerSlug) {
      const answer = await api(`/v1/community/profiles/${encodeURIComponent(readerSlug)}`);
      if (!answer.ok) {
        box.append(note("That reader profile is private or does not exist.", true));
      } else {
        const profile = (answer.data.profile as Record<string, unknown>) ?? {};
        const card = el("div", "community-card");
        card.append(subheading(String(profile.display_name ?? "A Lumcroft reader")));
        if (typeof profile.bio === "string" && profile.bio) card.append(el("p", "site-section-line", profile.bio));
        const lists = Array.isArray(profile.lists) ? (profile.lists as Record<string, unknown>[]) : [];
        for (const list of lists) {
          const line = el("p", "site-section-line", "Public list: ");
          const link = el("a", "", String(list.title ?? "Reading list"));
          link.href = `/community.html?list=${encodeURIComponent(String(list.slug ?? ""))}`;
          line.append(link);
          card.append(line);
        }
        box.append(card);
      }
    }
  };

  await fillShared();
}

// ---------------------------------------------------------------------------
// Reader profile
// ---------------------------------------------------------------------------

async function renderProfile(parent: HTMLElement): Promise<void> {
  const box = el("div", "community-block");
  box.id = "profile";
  box.append(subheading("Reader profile"), el("p", "public-muted", "Private by default. Your name on reviews and lists is \"A Lumcroft reader\" until you make the profile public."));
  const answer = await api("/v1/community/profile");
  const profile = (answer.ok ? answer.data.profile : {}) as Record<string, unknown>;

  const name = textInput("Your display name", 80, String(profile.display_name ?? ""));
  const slug = textInput("Reader address (for your public profile link)", 80, String(profile.slug ?? ""));
  const bio = textArea("A short bio", 500, 2, String(profile.bio ?? ""));
  const { row: publicRow, input: publicInput } = checkRow("Make my reader profile public", profile.is_public === true);
  const save = el("button", "site-button", "Save profile");
  save.type = "button";
  const msg = el("div", "public-review-notes");
  save.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const saved = await api("/v1/community/profile", {
        body: { display_name: name.value, bio: bio.value, slug: slug.value, public: publicInput.checked },
      });
      if (!saved.ok) {
        msg.replaceChildren(note(String(saved.data.error ?? "Your profile could not be saved."), true));
        return;
      }
      const held = (saved.data.profile as Record<string, unknown>) ?? {};
      msg.replaceChildren(note(held.is_public === true ? `Profile saved. Your public link is /community.html?reader=${String(held.slug ?? "")}` : "Profile saved. It is private."));
    };
    void run();
  });
  box.append(labelledInput("Display name", name), labelledInput("Reader address", slug), labelledInput("Bio", bio), publicRow, save, msg);
  parent.append(box);
}

// ---------------------------------------------------------------------------
// Reading lists
// ---------------------------------------------------------------------------

async function paintLists(wrap: HTMLElement): Promise<void> {
  wrap.replaceChildren();
  const answer = await api("/v1/community/lists");
  if (!answer.ok) {
    wrap.append(note(String(answer.data.error ?? "Your reading lists could not be loaded."), true));
    return;
  }
  const lists = Array.isArray(answer.data.lists) ? (answer.data.lists as ListEntry[]) : [];
  if (lists.length === 0) {
    wrap.append(el("p", "site-section-line", "No reading lists yet. Make one above."));
    return;
  }
  const refresh = (): Promise<void> => paintLists(wrap);
  for (const list of lists) {
    const card = el("div", "community-card");
    const titleLine = el("p");
    titleLine.append(el("strong", "", list.title || "Reading list"), ` · ${list.is_public ? "Public" : "Private"}`);
    card.append(titleLine);
    if (list.description) card.append(el("p", "site-section-line", list.description));
    const actions = el("div", "hero-actions");
    const msg = el("div", "public-review-notes");

    const toggle = el("button", "site-button quiet", list.is_public ? "Make private" : "Make public");
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const saved = await api("/v1/community/lists", {
          body: { id: list.id, title: list.title, description: list.description, public: !list.is_public },
        });
        if (!saved.ok) {
          msg.replaceChildren(note(String(saved.data.error ?? "The list could not be saved."), true));
          return;
        }
        await refresh();
      };
      void run();
    });
    actions.append(toggle);

    if (list.is_public && list.share_url) {
      const copy = el("button", "site-button quiet", "Copy share link");
      copy.type = "button";
      copy.addEventListener("click", () => {
        void copyLink(list.share_url ?? "", msg);
      });
      actions.append(copy, linkButton("Open public page", `/community.html?list=${encodeURIComponent(list.slug)}`));
    }

    const removeList = el("button", "site-button quiet", "Delete list");
    removeList.type = "button";
    removeList.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const removed = await api(`/v1/community/lists/${encodeURIComponent(list.id)}`, { method: "DELETE" });
        if (!removed.ok) {
          msg.replaceChildren(note(String(removed.data.error ?? "The list could not be deleted."), true));
          return;
        }
        await refresh();
      };
      void run();
    });
    actions.append(removeList);
    card.append(actions, msg);

    const shared = await api(`/v1/community/lists/shared/${encodeURIComponent(list.slug)}`);
    const items = shared.ok ? ((shared.data.list as Record<string, unknown>)?.items as SharedItem[] | undefined) ?? [] : [];
    if (items.length === 0) {
      card.append(el("p", "public-muted", "No books on this list yet."));
    } else {
      const itemList = el("ul", "public-report-list");
      for (const item of items) {
        const row = el("li");
        const line = el("span", "", `${item.title}${item.author ? ` by ${item.author}` : ""}${item.note ? ` — ${item.note}` : ""} `);
        row.append(line);
        const removeBook = el("button", "site-button quiet", "Remove");
        removeBook.type = "button";
        removeBook.addEventListener("click", () => {
          const run = async (): Promise<void> => {
            const changed = await api(`/v1/community/lists/${encodeURIComponent(list.id)}/books`, {
              body: { book_id: item.id, add: false },
            });
            if (!changed.ok) {
              msg.replaceChildren(note(String(changed.data.error ?? "The book could not be removed."), true));
              return;
            }
            await refresh();
          };
          void run();
        });
        row.append(removeBook);
        itemList.append(row);
      }
      card.append(itemList);
    }

    const picker = bookSelect();
    const addBook = el("button", "site-button quiet", "Add selected book");
    addBook.type = "button";
    addBook.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        if (!picker.value) {
          msg.replaceChildren(note("Pick a book first.", true));
          return;
        }
        const changed = await api(`/v1/community/lists/${encodeURIComponent(list.id)}/books`, {
          body: { book_id: picker.value, add: true },
        });
        if (!changed.ok) {
          msg.replaceChildren(note(String(changed.data.error ?? "The book could not be added."), true));
          return;
        }
        await refresh();
      };
      void run();
    });
    card.append(picker, addBook);
    wrap.append(card);
  }
}

function renderLists(parent: HTMLElement): void {
  const box = el("div", "community-block");
  box.id = "lists";
  box.append(
    subheading("Reading lists"),
    el("p", "public-muted", "A reading list starts private. Add books, then make it public when you want to share its link."),
  );
  const title = textInput("List title", 120);
  const description = textInput("Short description", 500);
  const { row: publicRow, input: publicInput } = checkRow("Make this list public now");
  const create = el("button", "site-button", "Create list");
  create.type = "button";
  const wrap = el("div");
  create.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const saved = await api("/v1/community/lists", {
        body: { title: title.value, description: description.value, public: publicInput.checked },
      });
      if (!saved.ok) {
        wrap.prepend(note(String(saved.data.error ?? "The list could not be created."), true));
        return;
      }
      await paintLists(wrap);
    };
    void run();
  });
  box.append(labelledInput("Title", title), labelledInput("Description", description), publicRow, create, wrap);
  parent.append(box);
  void paintLists(wrap);
}

// ---------------------------------------------------------------------------
// Book clubs
// ---------------------------------------------------------------------------

async function paintClubs(wrap: HTMLElement): Promise<void> {
  wrap.replaceChildren();
  const answer = await api("/v1/community/clubs");
  if (!answer.ok) {
    wrap.append(note(String(answer.data.error ?? "Book clubs could not be loaded."), true));
    return;
  }
  const refresh = (): Promise<void> => paintClubs(wrap);
  const mine = Array.isArray(answer.data.mine) ? (answer.data.mine as ClubEntry[]) : [];
  const publicClubs = Array.isArray(answer.data.clubs) ? (answer.data.clubs as ClubEntry[]) : [];

  wrap.append(subheading("Your clubs"));
  if (mine.length === 0) {
    wrap.append(el("p", "site-section-line", "You are not in a club yet. Create one or join a public club below."));
  }
  for (const club of mine) {
    const detail = await api(`/v1/community/clubs/shared/${encodeURIComponent(club.slug)}`);
    const full = detail.ok ? ((detail.data.club as ClubEntry) ?? club) : club;
    paintClub(wrap, { ...full, is_owner: club.is_owner === true || full.is_owner === true, is_member: true }, refresh);
  }

  const publicOnly = publicClubs.filter((club) => !mine.some((own) => own.slug === club.slug));
  wrap.append(subheading("Public clubs"));
  if (publicOnly.length === 0) {
    wrap.append(el("p", "site-section-line", "No other public clubs yet."));
  }
  for (const club of publicOnly) {
    paintClub(wrap, club, refresh);
  }
}

function renderClubs(parent: HTMLElement): void {
  const box = el("div", "community-block");
  box.id = "clubs";
  box.append(
    subheading("Book clubs"),
    el("p", "public-muted", "A club starts private with a join code. Make it public when you want any signed-in reader to find and join it."),
  );
  const name = textInput("Club name", 120);
  const description = textArea("What the club is about", 1000, 2);
  const picker = bookSelect();
  const { row: publicRow, input: publicInput } = checkRow("Make this club public now");
  const create = el("button", "site-button", "Create club");
  create.type = "button";
  const wrap = el("div");
  create.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const saved = await api("/v1/community/clubs", {
        body: {
          name: name.value,
          description: description.value,
          public: publicInput.checked,
          current_book_id: picker.value,
        },
      });
      if (!saved.ok) {
        wrap.prepend(note(String(saved.data.error ?? "The club could not be created."), true));
        return;
      }
      await paintClubs(wrap);
    };
    void run();
  });
  box.append(labelledInput("Name", name), labelledInput("Description", description), labelledInput("Current book", picker), publicRow, create, wrap);
  parent.append(box);
  void paintClubs(wrap);
}

// ---------------------------------------------------------------------------
// Feed and follows
// ---------------------------------------------------------------------------

async function paintFeed(wrap: HTMLElement): Promise<void> {
  wrap.replaceChildren();
  const answer = await api("/v1/community/feed");
  if (!answer.ok) {
    wrap.append(note(String(answer.data.error ?? "Your feed could not be loaded."), true));
    return;
  }
  const feed = (answer.data.feed as Record<string, unknown>) ?? {};
  const posts = Array.isArray(feed.posts) ? (feed.posts as UpdatePost[]) : [];
  if (posts.length === 0) {
    wrap.append(el("p", "site-section-line", "No updates from authors you follow yet. Follow an author from their public page."));
  }
  for (const post of posts) {
    const card = el("article", "community-card");
    const line = el("p");
    if (post.author_slug) {
      const link = el("a", "", post.author_name ?? "Author");
      link.href = `/authors/${encodeURIComponent(post.author_slug)}`;
      line.append(link, " ");
    }
    line.append(el("span", "", post.body));
    card.append(line);
    const report = el("a", "public-review-report-link", "Report this update");
    report.href = `/report.html?${new URLSearchParams({ type: "author_update", id: post.id }).toString()}#report`;
    card.append(report);
    wrap.append(card);
  }
  const following = await api("/v1/community/follows");
  const authors = following.ok && Array.isArray(following.data.following)
    ? (following.data.following as { slug: string; display_name: string }[])
    : [];
  if (authors.length > 0) {
    wrap.append(subheading("Authors you follow"));
    for (const author of authors) {
      const row = el("p", "site-section-line");
      const link = el("a", "", author.display_name || author.slug);
      link.href = `/authors/${encodeURIComponent(author.slug)}`;
      row.append(link, " ");
      const unfollow = el("button", "site-button quiet", "Unfollow");
      unfollow.type = "button";
      unfollow.addEventListener("click", () => {
        const run = async (): Promise<void> => {
          const answer = await api("/v1/community/follows", { body: { slug: author.slug, follow: false } });
          if (answer.ok) await paintFeed(wrap);
        };
        void run();
      });
      row.append(unfollow);
      wrap.append(row);
    }
  }
}

function renderFeed(parent: HTMLElement): void {
  const box = el("div", "community-block");
  box.id = "feed";
  box.append(subheading("Your feed"), el("p", "public-muted", "Updates from the authors you follow."));
  const wrap = el("div");
  box.append(wrap);
  parent.append(box);
  void paintFeed(wrap);
}

// ---------------------------------------------------------------------------
// Author updates
// ---------------------------------------------------------------------------

async function paintAuthorUpdates(wrap: HTMLElement): Promise<void> {
  wrap.replaceChildren();
  const answer = await api("/v1/community/authors/updates");
  if (!answer.ok) {
    wrap.append(note(String(answer.data.error ?? "Author updates could not be loaded."), true));
    return;
  }
  const data = (answer.data.updates as Record<string, unknown>) ?? {};
  const authorSlug = typeof data.author_slug === "string" ? data.author_slug : "";
  const canPost = data.can_post === true;
  const posts = Array.isArray(data.posts) ? (data.posts as UpdatePost[]) : [];

  if (!authorSlug) {
    wrap.append(
      el(
        "p",
        "site-section-line",
        "Author updates are for approved authors: an active author profile with at least one approved published book.",
      ),
    );
    return;
  }
  const pageLine = el("p", "site-section-line", "Your public author page: ");
  const pageLink = el("a", "", `/authors/${authorSlug}`);
  pageLink.href = `/authors/${encodeURIComponent(authorSlug)}`;
  pageLine.append(pageLink);
  wrap.append(pageLine);

  if (canPost) {
    const text = textArea("A short public update (up to 500 characters)", 500, 3);
    const post = el("button", "site-button", "Post update");
    post.type = "button";
    const msg = el("div", "public-review-notes");
    post.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const saved = await api("/v1/community/authors/updates", { body: { body: text.value } });
        if (!saved.ok) {
          if (saved.data.needs_consent === true) {
            const line = note("Accept the community rules before posting an update. ", true);
            const rulesLink = el("a", "", "Read and accept the rules");
            rulesLink.href = "/community.html#rules";
            line.append(rulesLink);
            msg.replaceChildren(line);
          } else {
            msg.replaceChildren(note(String(saved.data.error ?? "The update could not be posted."), true));
          }
          return;
        }
        await paintAuthorUpdates(wrap);
      };
      void run();
    });
    wrap.append(labelledInput("New update", text), post, msg);
  } else {
    wrap.append(el("p", "site-section-line", "Only approved authors can post updates."));
  }

  if (posts.length === 0) {
    wrap.append(el("p", "public-muted", "You have not posted an update yet."));
  }
  for (const post of posts) {
    const card = el("article", "community-card");
    card.append(el("p", "", post.body));
    const actions = el("div", "hero-actions");
    if (post.status && post.status !== "visible") {
      actions.append(el("span", "public-muted", `Hidden by a moderator (${post.status}).`));
    }
    const remove = el("button", "site-button quiet", "Delete update");
    remove.type = "button";
    remove.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const removed = await api(`/v1/community/authors/updates/${encodeURIComponent(post.id)}`, { method: "DELETE" });
        if (removed.ok) await paintAuthorUpdates(wrap);
      };
      void run();
    });
    actions.append(remove);
    card.append(actions);
    wrap.append(card);
  }
}

function renderAuthorUpdates(parent: HTMLElement): void {
  const box = el("div", "community-block");
  box.id = "author-updates";
  box.append(subheading("Author updates"), el("p", "public-muted", "Short public updates on your author page. Followers see them in their feed and notifications."));
  const wrap = el("div");
  box.append(wrap);
  parent.append(box);
  void paintAuthorUpdates(wrap);
}

// ---------------------------------------------------------------------------
// Admin moderation queue and audit
// ---------------------------------------------------------------------------

async function renderModeration(box: HTMLElement): Promise<void> {
  box.append(subheading("Moderation queue"), el("p", "public-muted", "Every report from a reader, including copyright and abuse notices. Hide, restore or remove a post only with a reason; every action is audited."));
  const status = el("select", "public-review-select");
  for (const [value, label] of [
    ["open", "Open reports"],
    ["actioned", "Actioned reports"],
    ["dismissed", "Dismissed reports"],
    ["all", "All reports"],
  ] as const) {
    const option = el("option", "", label);
    option.value = value;
    status.append(option);
  }
  const load = el("button", "site-button quiet", "Load queue");
  load.type = "button";
  const queueWrap = el("div");
  const auditWrap = el("div");

  const paintAudit = async (): Promise<void> => {
    auditWrap.replaceChildren(subheading("Moderation audit"));
    const answer = await api("/v1/community/moderation/audit");
    if (!answer.ok) {
      auditWrap.append(note(String(answer.data.error ?? "The audit could not be loaded."), true));
      return;
    }
    const entries = Array.isArray(answer.data.entries) ? (answer.data.entries as Record<string, unknown>[]) : [];
    if (entries.length === 0) {
      auditWrap.append(el("p", "site-section-line", "No moderation actions yet."));
      return;
    }
    const list = el("ul", "public-report-list");
    for (const entry of entries) {
      const detail = (entry.detail as Record<string, unknown>) ?? {};
      list.append(
        el(
          "li",
          "",
          `${String(entry.action)} on ${String(entry.target)}: ${String(detail.reason ?? "")} (${String(detail.previous_status ?? "none")} → ${String(detail.new_status ?? "none")})`,
        ),
      );
    }
    auditWrap.append(list);
  };

  const paintQueue = async (): Promise<void> => {
    queueWrap.replaceChildren(el("p", "site-section-line", "Loading the queue…"));
    const answer = await api(`/v1/community/moderation/queue?status=${encodeURIComponent(status.value)}`);
    queueWrap.replaceChildren();
    if (!answer.ok) {
      queueWrap.append(note(String(answer.data.error ?? "The queue could not be loaded."), true));
      return;
    }
    const queue = (answer.data.queue as Record<string, unknown>) ?? {};
    const reports = Array.isArray(queue.reports) ? (queue.reports as Record<string, unknown>[]) : [];
    if (reports.length === 0) {
      queueWrap.append(el("p", "site-section-line", "No reports with this status."));
      return;
    }
    for (const report of reports) {
      const card = el("article", "community-card");
      card.append(
        el(
          "p",
          "public-muted",
          `${String(report.target_type)} · ${String(report.status)} · reason: ${String(report.reason || "none")}`,
        ),
      );
      if (report.detail) card.append(el("p", "site-section-line", `Detail: ${String(report.detail)}`));
      if (report.contact) card.append(el("p", "public-muted", `Contact: ${String(report.contact)}`));
      if (report.target_id) card.append(el("p", "public-muted", `Target id: ${String(report.target_id)}`));
      const target = report.target as Record<string, unknown> | null;
      if (target) {
        card.append(
          el(
            "p",
            "site-section-line",
            `Post status: ${String(target.status ?? "unknown")}${target.book_title ? ` · book: ${String(target.book_title)}` : ""}`,
          ),
        );
        if (target.body) card.append(el("blockquote", "", String(target.body)));
      }
      if (report.resolution) card.append(el("p", "public-muted", `Resolution: ${String(report.resolution)}`));
      if (report.status === "open") {
        const reason = textInput("Reason for the action (recorded in the audit)", 300);
        const actions = el("div", "hero-actions");
        const msg = el("div", "public-review-notes");
        for (const [action, label] of [
          ["hide", "Hide"],
          ["restore", "Restore"],
          ["remove", "Remove"],
          ["dismiss", "Dismiss"],
        ] as const) {
          const button = el("button", "site-button quiet", label);
          button.type = "button";
          button.addEventListener("click", () => {
            const run = async (): Promise<void> => {
              msg.replaceChildren();
              const acted = await api(`/v1/community/moderation/reports/${encodeURIComponent(String(report.id ?? ""))}/act`, {
                body: { action, reason: reason.value },
              });
              if (!acted.ok) {
                msg.replaceChildren(note(String(acted.data.error ?? "The action could not be saved."), true));
                return;
              }
              const result = (acted.data.moderation as Record<string, unknown>) ?? {};
              msg.replaceChildren(note(`Recorded: ${String(result.action)} → ${String(result.new_status ?? "no change")} (audit #${String(result.audit_id ?? "")}).`));
              await paintQueue();
              await paintAudit();
            };
            void run();
          });
          actions.append(button);
        }
        card.append(reason, actions, msg);
      }
      queueWrap.append(card);
    }
  };

  load.addEventListener("click", () => {
    void paintQueue();
    void paintAudit();
  });
  box.append(labelledInput("Show", status), load, queueWrap, auditWrap);
  await paintQueue();
  await paintAudit();
}

// ---------------------------------------------------------------------------
// Page start
// ---------------------------------------------------------------------------

async function renderDashboard(box: HTMLElement): Promise<void> {
  box.hidden = false;
  box.append(heading("Your community"));
  await renderProfile(box);
  renderLists(box);
  renderClubs(box);
  renderFeed(box);
  renderAuthorUpdates(box);
}

async function start(): Promise<void> {
  if (!root) return;
  mountFrame({ active: "community" });
  const page = el("main", "site-main site-narrow public-page");
  page.id = "main";
  root.replaceChildren(page);

  const head = el("header", "page-intro");
  head.append(
    el("p", "hero-kicker", "Community"),
    el("h1", "page-title", "Talk about books"),
    el(
      "p",
      "page-lead",
      "Reviews and ratings, author updates, reading lists and book clubs. Private by default, public only when you choose. One set of rules keeps it useful for everyone.",
    ),
  );
  const headActions = el("div", "hero-actions");
  headActions.append(
    linkButton("Community rules", "#rules"),
    linkButton("Report abuse or copyright", SITE.report),
  );
  head.append(headActions);
  page.append(head);

  const sharedBox = sectionBox("shared");
  sharedBox.hidden = true;
  page.append(sharedBox);

  const rulesBox = sectionBox("rules");
  page.append(rulesBox);

  const dashBox = sectionBox("dashboard");
  dashBox.hidden = true;
  page.append(dashBox);

  const modBox = sectionBox("moderation");
  modBox.hidden = true;
  page.append(modBox);

  const meAnswer = await api("/v1/auth/me");
  if (meAnswer.ok && meAnswer.data.user && typeof meAnswer.data.user === "object") {
    const user = meAnswer.data.user as Record<string, unknown>;
    me = {
      id: String(user.id ?? ""),
      is_admin: user.is_admin === true,
      display_name: typeof user.display_name === "string" ? user.display_name : null,
    };
  } else {
    me = null;
  }

  const bookAnswer = await api("/v1/discover/search?limit=50");
  books = bookAnswer.ok && Array.isArray(bookAnswer.data.books)
    ? (bookAnswer.data.books as Record<string, unknown>[]).map((book) => ({
        id: String(book.id ?? ""),
        title: String(book.title ?? "Untitled"),
        author: typeof book.author === "string" ? book.author : undefined,
      }))
    : [];

  await renderRules(rulesBox);
  await renderShared(sharedBox);

  if (me) {
    await renderDashboard(dashBox);
    if (me.is_admin) {
      modBox.hidden = false;
      await renderModeration(modBox);
    }
  } else {
    const signInBox = sectionBox("signin");
    signInBox.append(
      heading("Join the community"),
      el(
        "p",
        "site-section-line",
        "Sign in to review books, follow authors, make reading lists and join book clubs. Reading reviews, public lists and public clubs needs no account.",
      ),
    );
    signInBox.append(linkButton("Sign in", signInHref({ next: "/community.html" })));
    page.append(signInBox);
  }

  if (params.get("list") || params.get("club") || params.get("reader")) {
    sharedBox.scrollIntoView?.();
  }
  revealPage();
}

void start();
