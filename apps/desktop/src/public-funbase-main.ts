// Public fanbase page at `/f/<slug>`.
//
// Shows the author's fanbase, the author's posts, and the comments with one
// level of replies and like/love reactions. Reading is public. Joining,
// commenting, reacting and reporting need a signed in Lumcroft account with a
// verified email. The fanbase author also gets post tools and a moderation
// queue here. Every string is written with textContent; the Worker and
// Postgres decide every permission and the page only shows the answer.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { signInHref } from "./post-signin";
import { mountFrame } from "./site/frame";
import { applyTheme, storedTheme } from "./theme";

interface FanbaseInfo {
  id: string;
  slug: string;
  name: string;
  description: string;
  url: string;
}

interface FanbasePost {
  id: string;
  fanbase_id: string;
  title: string;
  body: string;
  pinned: boolean;
  author_name: string;
  created_at: string;
  updated_at: string;
  comments_count: number;
}

interface FanbasePage {
  fanbase: FanbaseInfo;
  author: { slug: string; display_name: string };
  posts: FanbasePost[];
  members: number;
  joined: boolean;
  is_owner: boolean;
  signed_in: boolean;
  email_verified: boolean;
  banned: boolean;
  locked: boolean;
  can_comment: boolean;
}

interface FanbaseComment {
  id: string;
  post_id: string;
  parent_id: string | null;
  body: string;
  status: string;
  flagged: boolean;
  created_at: string;
  commenter_name: string;
  is_me: boolean;
  is_author: boolean;
  commenter_id: string | null;
  can_delete: boolean;
  reactions: { like: number; love: number };
  my_reaction: string | null;
}

interface CommentList {
  post: { id: string; title: string; body: string };
  fanbase_slug: string;
  is_owner: boolean;
  can_comment: boolean;
  signed_in: boolean;
  comments: FanbaseComment[];
}

interface QueueComment {
  id: string;
  post_id: string;
  post_title: string;
  body: string;
  status: string;
  link_count: number;
  flagged: boolean;
  created_at: string;
  commenter_name: string;
  commenter_id: string;
}

interface QueueReport {
  id: string;
  reason: string;
  detail: string;
  status: string;
  created_at: string;
  comment: {
    id: string;
    body: string;
    status: string;
    user_id: string;
    post_id: string;
    commenter_name: string;
  } | null;
}

interface QueueAnswer {
  pending: QueueComment[];
  reports: QueueReport[];
}

await initLanguage();
applyTheme(storedTheme());
document.body.classList.add("site-doc");

const root = document.querySelector<HTMLElement>("#app");
const slug = slugOf();
const openPosts = new Set<string>();

function slugOf(): string {
  const match = /^\/f\/([^/]+)\/?$/.exec(window.location.pathname);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return "";
    }
  }
  return new URLSearchParams(window.location.search).get("slug") ?? "";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function notice(text: string, isError = false): HTMLElement {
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

function when(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function frame(): HTMLElement {
  mountFrame({ active: "community" });
  const page = el("main", "site-main site-narrow public-page");
  page.id = "main";
  root?.replaceChildren(page);
  return page;
}

function renderLoading(): void {
  const page = frame();
  const loading = el("div", "public-loading");
  loading.setAttribute("role", "status");
  loading.append(
    el("span", "public-skeleton"),
    el("span", "public-skeleton is-short"),
    el("p", "", "Loading the fanbase…"),
  );
  page.append(loading);
  revealPage();
}

function renderNotFound(): void {
  document.title = "Fanbase not found - Lumcroft";
  const page = frame();
  const head = el("div", "page-intro");
  head.append(
    el("p", "hero-kicker", "Fanbases"),
    el("h1", "page-title", "This fanbase was not found"),
    el("p", "page-lead", "The address is wrong, or this author has not opened a fanbase yet."),
  );
  const actions = el("div", "hero-actions");
  const home = el("a", "site-button", "Open Lumcroft");
  home.href = "/";
  actions.append(home);
  head.append(actions);
  page.append(head);
  revealPage();
}

function renderError(text: string, retry: () => void): void {
  const page = frame();
  const box = el("div", "public-error");
  box.setAttribute("role", "alert");
  box.append(el("h1", "page-title", "The fanbase could not load"), el("p", "page-lead", text));
  const again = el("button", "site-button", "Try again");
  again.type = "button";
  again.addEventListener("click", retry);
  box.append(again);
  page.append(box);
  revealPage();
}

let current: FanbasePage | null = null;
let statusNote: HTMLElement | null = null;
let postsHost: HTMLElement | null = null;
let queueHost: HTMLElement | null = null;
let joinHost: HTMLElement | null = null;
let composerHost: HTMLElement | null = null;
let editingPost: string | null = null;

function say(text: string, isError = false): void {
  if (statusNote) statusNote.replaceWith((statusNote = notice(text, isError)));
}

async function load(): Promise<void> {
  if (!slug) {
    renderNotFound();
    return;
  }
  renderLoading();
  const answer = await api(`/v1/funbase/public/${encodeURIComponent(slug)}`);
  if (answer.status === 404) {
    renderNotFound();
    return;
  }
  if (!answer.ok) {
    renderError(String(answer.data.error ?? "The fanbase is not available right now."), () => void load());
    return;
  }
  current = answer.data as unknown as FanbasePage;
  paint();
}

function paint(): void {
  if (!current) return;
  const data = current;
  document.title = `${data.fanbase.name} - Lumcroft`;
  const page = frame();

  const head = el("header", "public-author-head");
  const avatar = el("div", "public-avatar", (data.fanbase.name || "F").slice(0, 1).toUpperCase());
  const words = el("div", "public-author-words");
  words.append(el("p", "hero-kicker", "Author fanbase"), el("h1", "page-title", data.fanbase.name));
  if (data.fanbase.description) words.append(el("p", "page-lead", data.fanbase.description));
  const byline = el("p", "public-byline");
  byline.append(el("span", "", "By "));
  const authorLink = el("a", "", data.author.display_name || "Author");
  authorLink.href = `/authors/${encodeURIComponent(data.author.slug)}`;
  byline.append(authorLink);
  words.append(byline);

  joinHost = el("div", "funbase-join");
  words.append(joinHost);
  paintJoin();

  if (data.is_owner) {
    const studio = el("a", "site-button quiet", "Open Author Studio");
    studio.href = "/studio.html?tab=fanbase";
    joinHost.append(studio);
  }
  head.append(avatar, words);
  page.append(head);

  statusNote = notice("");
  statusNote.hidden = true;
  page.append(statusNote);

  queueHost = el("section", "site-section funbase-queue");
  queueHost.id = "moderation";
  page.append(queueHost);

  const postsSection = el("section", "site-section funbase-posts");
  postsSection.append(el("h2", "site-section-title", "Posts"));
  if (data.is_owner) {
    composerHost = el("div", "funbase-composer-card");
    postsSection.append(composerHost);
    paintPostForm();
  }
  postsHost = el("div", "funbase-post-list");
  postsSection.append(postsHost);
  page.append(postsSection);

  paintPosts();
  if (data.is_owner) void loadQueue();
  revealPage();
}

function paintJoin(): void {
  if (!current || !joinHost) return;
  const data = current;
  joinHost.replaceChildren();
  const count = el("span", "public-muted", `${String(data.members)} ${data.members === 1 ? "member" : "members"}`);
  joinHost.append(count);
  if (data.is_owner) return;
  if (!data.signed_in) {
    const signIn = el("a", "site-button quiet", "Sign in to join");
    signIn.href = signInHref({ next: `/f/${encodeURIComponent(data.fanbase.slug)}` });
    joinHost.append(signIn);
    return;
  }
  const joinButton = el("button", "site-button quiet", data.joined ? "Leave fanbase" : "Join fanbase");
  joinButton.type = "button";
  joinButton.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const answer = await api("/v1/funbase/join", {
        body: { slug: data.fanbase.slug, join: !data.joined },
      });
      if (!answer.ok) {
        say(String(answer.data.error ?? "Your membership could not be changed."), true);
        return;
      }
      const held = (answer.data.join as Record<string, unknown>) ?? {};
      data.joined = held.joined === true;
      data.members = Number(held.members ?? data.members);
      paintJoin();
      say(data.joined ? "You joined the fanbase." : "You left the fanbase.");
    };
    void run();
  });
  joinHost.append(joinButton);
}

// ---------------------------------------------------------------------------
// Author post tools
// ---------------------------------------------------------------------------

function paintPostForm(): void {
  if (!composerHost || !current) return;
  composerHost.replaceChildren();
  const editing = editingPost ? current.posts.find((post) => post.id === editingPost) ?? null : null;
  const title = el("input", "public-review-select");
  title.type = "text";
  title.maxLength = 120;
  title.placeholder = "Post title";
  title.value = editing?.title ?? "";
  const body = el("textarea", "public-review-text");
  body.rows = 5;
  body.maxLength = 5000;
  body.placeholder = "Write an update for your readers";
  body.value = editing?.body ?? "";
  const titleLabel = el("label", "public-review-label", "Title");
  titleLabel.append(title);
  const bodyLabel = el("label", "public-review-label", "Post");
  bodyLabel.append(body);
  const row = el("div", "hero-actions");
  const save = el("button", "site-button", editing ? "Save post" : "Publish post");
  save.type = "button";
  save.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const answer = await api("/v1/funbase/posts", {
        body: { id: editing?.id ?? "", title: title.value, body: body.value },
      });
      if (!answer.ok) {
        say(String(answer.data.error ?? "The post could not be saved."), true);
        return;
      }
      editingPost = null;
      say(editing ? "Post saved." : "Post published.");
      await reloadPage();
    };
    void run();
  });
  row.append(save);
  if (editing) {
    const cancel = el("button", "site-button quiet", "Cancel edit");
    cancel.type = "button";
    cancel.addEventListener("click", () => {
      editingPost = null;
      paintPostForm();
    });
    row.append(cancel);
  }
  composerHost.append(titleLabel, bodyLabel, row);
}

async function reloadPage(): Promise<void> {
  const answer = await api(`/v1/funbase/public/${encodeURIComponent(slug)}`);
  if (!answer.ok) {
    say(String(answer.data.error ?? "The fanbase could not be refreshed."), true);
    return;
  }
  current = answer.data as unknown as FanbasePage;
  if (postsHost) {
    paintJoin();
    paintPostForm();
    paintPosts();
    if (current.is_owner) void loadQueue();
  }
}

function paintPosts(): void {
  if (!postsHost || !current) return;
  const data = current;
  postsHost.replaceChildren();
  if (data.posts.length === 0) {
    postsHost.append(el("p", "site-section-line", "No posts yet. The author's updates will appear here."));
    return;
  }
  for (const post of data.posts) {
    const card = el("article", "funbase-post-card");
    card.id = `post-${post.id}`;
    const head = el("div", "funbase-post-head");
    if (post.pinned) head.append(el("span", "funbase-badge", "Pinned"));
    head.append(el("h3", "funbase-post-title", post.title));
    card.append(head);
    const meta = el("p", "public-muted funbase-post-meta");
    meta.append(
      el("span", "funbase-author-mark", "Author post"),
      ` · ${post.author_name || "Author"} · ${when(post.created_at)}`,
    );
    card.append(meta);
    const text = el("p", "funbase-post-body", post.body);
    card.append(text);

    const actions = el("div", "funbase-post-actions");
    const commentsButton = el("button", "site-button quiet", `Comments (${String(post.comments_count ?? 0)})`);
    commentsButton.type = "button";
    commentsButton.setAttribute("aria-expanded", String(openPosts.has(post.id)));
    const commentBox = el("div", "funbase-comments");
    commentBox.hidden = !openPosts.has(post.id);
    commentsButton.addEventListener("click", () => {
      if (openPosts.has(post.id)) {
        openPosts.delete(post.id);
        commentBox.hidden = true;
        commentsButton.setAttribute("aria-expanded", "false");
        return;
      }
      openPosts.add(post.id);
      commentBox.hidden = false;
      commentsButton.setAttribute("aria-expanded", "true");
      void loadComments(post, commentBox);
    });
    actions.append(commentsButton);

    if (data.is_owner) {
      const pin = el("button", "site-button quiet", post.pinned ? "Unpin" : "Pin");
      pin.type = "button";
      pin.addEventListener("click", () => {
        const run = async (): Promise<void> => {
          const answer = await api(`/v1/funbase/posts/${encodeURIComponent(post.id)}/pin`, { body: { pinned: !post.pinned } });
          if (!answer.ok) {
            say(String(answer.data.error ?? "The post could not be changed."), true);
            return;
          }
          await reloadPage();
        };
        void run();
      });
      const edit = el("button", "site-button quiet", "Edit");
      edit.type = "button";
      edit.addEventListener("click", () => {
        editingPost = post.id;
        paintPostForm();
        composerHost?.scrollIntoView({ block: "center" });
      });
      const remove = el("button", "site-button quiet", "Delete post");
      remove.type = "button";
      remove.addEventListener("click", () => {
        const run = async (): Promise<void> => {
          const answer = await api(`/v1/funbase/posts/${encodeURIComponent(post.id)}`, { method: "DELETE" });
          if (!answer.ok) {
            say(String(answer.data.error ?? "The post could not be deleted."), true);
            return;
          }
          openPosts.delete(post.id);
          say("Post deleted.");
          await reloadPage();
        };
        void run();
      });
      actions.append(pin, edit, remove);
    }
    card.append(actions, commentBox);
    postsHost.append(card);
    if (openPosts.has(post.id)) void loadComments(post, commentBox);
  }
}

// ---------------------------------------------------------------------------
// Comments, replies, reactions and reports
// ---------------------------------------------------------------------------

async function loadComments(post: FanbasePost, box: HTMLElement): Promise<void> {
  box.replaceChildren(el("p", "public-loading-line", "Loading comments…"));
  const answer = await api(`/v1/funbase/posts/${encodeURIComponent(post.id)}/comments`);
  if (!answer.ok) {
    box.replaceChildren(notice(String(answer.data.error ?? "Comments are not available right now."), true));
    return;
  }
  paintComments(post, box, answer.data as unknown as CommentList);
}

function paintComments(post: FanbasePost, box: HTMLElement, list: CommentList): void {
  box.replaceChildren();
  const visible = list.comments.filter((item) => item.status === "visible" || item.status === "pending");
  const tops = visible.filter((item) => !item.parent_id);
  if (tops.length === 0) box.append(el("p", "public-muted", "No comments yet. Start the discussion."));
  for (const top of tops) {
    box.append(commentNode(post, top, list, null));
    for (const reply of visible.filter((item) => item.parent_id === top.id)) {
      const node = commentNode(post, reply, list, top);
      node.classList.add("is-reply");
      box.append(node);
    }
  }
  box.append(commentComposer(post, list, box));
}

function commentNode(post: FanbasePost, item: FanbaseComment, list: CommentList, parent: FanbaseComment | null): HTMLElement {
  const wrap = el("div", "funbase-comment");
  wrap.id = `comment-${item.id}`;
  const head = el("p", "funbase-comment-head");
  head.append(el("strong", "funbase-comment-name", item.commenter_name || "A Lumcroft reader"));
  if (item.is_author) head.append(el("span", "funbase-badge", "Author"));
  if (item.is_me) head.append(el("span", "funbase-badge quiet", "You"));
  if (item.status === "pending") head.append(el("span", "funbase-badge warn", "Waiting for review"));
  head.append(el("span", "public-muted", ` · ${when(item.created_at)}`));
  wrap.append(head);
  wrap.append(el("p", "funbase-comment-body", item.body));

  const row = el("div", "funbase-comment-actions");
  if (item.status === "visible") {
    for (const kind of ["like", "love"] as const) {
      const active = item.my_reaction === kind;
      const count = item.reactions[kind] ?? 0;
      const button = el("button", `site-button quiet funbase-react${active ? " is-active" : ""}`, `${kind === "like" ? "Like" : "Love"} (${String(count)})`);
      button.type = "button";
      button.setAttribute("aria-pressed", String(active));
      button.addEventListener("click", () => {
        const run = async (): Promise<void> => {
          if (!list.signed_in) {
            window.location.assign(signInHref({ next: `/f/${encodeURIComponent(slug)}` }));
            return;
          }
          const answer = await api(`/v1/funbase/comments/${encodeURIComponent(item.id)}/react`, {
            body: { kind: active ? "" : kind },
          });
          if (!answer.ok) {
            say(String(answer.data.error ?? "Your reaction could not be saved."), true);
            return;
          }
          const box = wrap.closest(".funbase-comments") as HTMLElement | null;
          if (box) await loadComments(post, box);
        };
        void run();
      });
      row.append(button);
    }
  }
  if (item.status === "visible" && !parent) {
    const reply = el("button", "site-button quiet", "Reply");
    reply.type = "button";
    reply.addEventListener("click", () => {
      const box = wrap.closest(".funbase-comments") as HTMLElement | null;
      if (!box || !current) return;
      box.replaceChildren();
      paintCommentsWithReply(post, box, list, item);
    });
    row.append(reply);
  }
  if (item.status === "visible" && !item.is_me) {
    const report = el("button", "site-button quiet", "Report");
    report.type = "button";
    report.addEventListener("click", () => {
      if (reportForm.parentElement) {
        reportForm.remove();
        return;
      }
      wrap.append(reportForm);
    });
    const reportForm = el("div", "funbase-report-form");
    const reason = el("select", "public-review-select");
    for (const [value, label] of [["spam", "Spam"], ["abuse", "Abuse"], ["nudity", "Nudity or sexual content"], ["other", "Other"]] as const) {
      const option = el("option", "", label);
      option.value = value;
      reason.append(option);
    }
    const detail = el("input", "public-review-select");
    detail.type = "text";
    detail.maxLength = 500;
    detail.placeholder = "Short note (optional)";
    const send = el("button", "site-button quiet", "Send report");
    send.type = "button";
    const reportMessage = el("div", "public-review-notes");
    send.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const answer = await api(`/v1/funbase/comments/${encodeURIComponent(item.id)}/report`, {
          body: { reason: reason.value, detail: detail.value },
        });
        if (!answer.ok) {
          reportMessage.replaceChildren(notice(String(answer.data.error ?? "The report could not be sent."), true));
          return;
        }
        reportMessage.replaceChildren(notice(answer.data.already_open === true ? "You already reported this comment." : "Thank you. The report was sent to the author and the moderators."));
      };
      void run();
    });
    reportForm.append(reason, detail, send, reportMessage);
    row.append(report);
  }
  if (item.can_delete) {
    const remove = el("button", "site-button quiet", "Delete");
    remove.type = "button";
    remove.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const answer = await api(`/v1/funbase/comments/${encodeURIComponent(item.id)}`, { method: "DELETE" });
        if (!answer.ok) {
          say(String(answer.data.error ?? "The comment could not be deleted."), true);
          return;
        }
        const box = wrap.closest(".funbase-comments") as HTMLElement | null;
        if (box) await loadComments(post, box);
      };
      void run();
    });
    row.append(remove);
  }
  if (list.is_owner && item.status === "pending") {
    const approve = el("button", "site-button quiet", "Approve");
    approve.type = "button";
    approve.addEventListener("click", () => {
      void moderateComment(post, wrap, item.id, "approve", "Approved");
    });
    row.append(approve);
  }
  if (list.is_owner && item.status === "visible") {
    const hide = el("button", "site-button quiet", "Hide");
    hide.type = "button";
    hide.addEventListener("click", () => {
      void moderateComment(post, wrap, item.id, "hide", "Hidden by the fanbase author");
    });
    row.append(hide);
  }
  if (list.is_owner && item.commenter_id && !item.is_author && item.status === "visible") {
    const ban = el("button", "site-button quiet", "Ban from fanbase");
    ban.type = "button";
    ban.addEventListener("click", () => {
      const run = async (): Promise<void> => {
        const answer = await api("/v1/funbase/ban", {
          body: { user_id: item.commenter_id, reason: "Broke the fanbase rules" },
        });
        if (!answer.ok) {
          say(String(answer.data.error ?? "The account could not be banned."), true);
          return;
        }
        say("The account is banned from your fanbase.");
        const box = wrap.closest(".funbase-comments") as HTMLElement | null;
        if (box) await loadComments(post, box);
      };
      void run();
    });
    row.append(ban);
  }
  wrap.append(row);
  return wrap;
}

async function moderateComment(post: FanbasePost, node: HTMLElement, commentId: string, action: string, reason: string): Promise<void> {
  const answer = await api(`/v1/funbase/comments/${encodeURIComponent(commentId)}/moderate`, {
    body: { action, reason },
  });
  if (!answer.ok) {
    say(String(answer.data.error ?? "The comment could not be changed."), true);
    return;
  }
  const box = node.closest(".funbase-comments") as HTMLElement | null;
  if (box) await loadComments(post, box);
  if (current?.is_owner) void loadQueue();
}

function paintCommentsWithReply(post: FanbasePost, box: HTMLElement, list: CommentList, parent: FanbaseComment): void {
  paintComments(post, box, list);
  box.append(commentComposer(post, list, box, parent));
}

function commentComposer(post: FanbasePost, list: CommentList, box: HTMLElement, parent: FanbaseComment | null = null): HTMLElement {
  const wrap = el("div", "funbase-comment-compose");
  if (!list.signed_in) {
    const line = el("p", "public-muted", "Sign in with a Lumcroft account to comment. ");
    const link = el("a", "", "Sign in");
    link.href = signInHref({ next: `/f/${encodeURIComponent(slug)}` });
    line.append(link);
    wrap.append(line);
    return wrap;
  }
  if (!list.can_comment) {
    wrap.append(notice("Commenting is not available on this account in this fanbase."));
    return wrap;
  }
  if (parent) wrap.append(el("p", "public-muted", `Replying to ${parent.commenter_name || "a reader"}.`));
  const area = el("textarea", "public-review-text");
  area.rows = 3;
  area.maxLength = 1000;
  area.placeholder = parent ? "Write a reply" : "Write a comment";
  const send = el("button", "site-button", parent ? "Post reply" : "Post comment");
  send.type = "button";
  const message = el("div", "public-review-notes");
  send.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const answer = await api(`/v1/funbase/posts/${encodeURIComponent(post.id)}/comments`, {
        body: { body: area.value, parent_id: parent?.id ?? "" },
      });
      if (!answer.ok) {
        const text = String(answer.data.error ?? "The comment could not be posted.");
        message.replaceChildren(notice(text, true));
        if (answer.status === 403 && /Verify your email/i.test(text)) {
          message.append(verifyBox(box, post, list));
        }
        return;
      }
      const held = (answer.data.comment as Record<string, unknown>) ?? {};
      if (held.status === "pending") {
        message.replaceChildren(notice("Your comment is waiting for review by the author."));
      }
      await loadComments(post, box);
    };
    void run();
  });
  wrap.append(area, send, message);
  return wrap;
}

function verifyBox(box: HTMLElement, post: FanbasePost, list: CommentList): HTMLElement {
  const verify = el("div", "funbase-verify");
  const code = el("input", "public-review-select");
  code.type = "text";
  code.maxLength = 6;
  code.placeholder = "Six digit code";
  const sendCode = el("button", "site-button quiet", "Send code to my email");
  sendCode.type = "button";
  const confirm = el("button", "site-button", "Verify email");
  confirm.type = "button";
  const message = el("div", "public-review-notes");
  sendCode.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const answer = await api("/v1/auth/email/verify/request", { body: {} });
      message.replaceChildren(
        notice(
          answer.ok ? String(answer.data.message ?? "We sent a six digit code to your email.") : String(answer.data.error ?? "The code could not be sent."),
          !answer.ok,
        ),
      );
    };
    void run();
  });
  confirm.addEventListener("click", () => {
    const run = async (): Promise<void> => {
      const answer = await api("/v1/auth/email/verify/confirm", { body: { code: code.value } });
      if (!answer.ok) {
        message.replaceChildren(notice(String(answer.data.error ?? "That code is wrong or has expired."), true));
        return;
      }
      list.can_comment = true;
      if (current) current.email_verified = true;
      await loadComments(post, box);
    };
    void run();
  });
  verify.append(el("p", "public-muted", "Verify your email address before commenting."), sendCode, code, confirm, message);
  return verify;
}

// ---------------------------------------------------------------------------
// Author moderation queue
// ---------------------------------------------------------------------------

async function loadQueue(): Promise<void> {
  if (!queueHost || !current) return;
  const answer = await api(`/v1/funbase/queue?slug=${encodeURIComponent(current.fanbase.slug)}`);
  if (!answer.ok) return;
  const queue = (answer.data.queue as QueueAnswer) ?? { pending: [], reports: [] };
  queueHost.replaceChildren();
  const pending = Array.isArray(queue.pending) ? queue.pending : [];
  const reports = Array.isArray(queue.reports) ? queue.reports : [];
  if (pending.length === 0 && reports.length === 0) {
    queueHost.hidden = true;
    return;
  }
  queueHost.hidden = false;
  queueHost.append(el("h2", "site-section-title", "Review queue"));
  if (pending.length > 0) {
    queueHost.append(el("h3", "public-review-heading", "Comments waiting for review"));
    for (const item of pending) {
      const card = el("div", "community-card funbase-queue-item");
      const meta = el("p", "public-muted", `${item.commenter_name} · ${when(item.created_at)} · ${item.post_title || "Post"}`);
      if (item.link_count > 0) meta.append(` · ${String(item.link_count)} link${item.link_count === 1 ? "" : "s"}`);
      card.append(meta, el("p", "funbase-comment-body", item.body));
      const row = el("div", "hero-actions");
      const approve = el("button", "site-button quiet", "Approve");
      approve.type = "button";
      approve.addEventListener("click", () => {
        void queueAct(item.id, "approve", "Approved").then(() => loadQueue());
      });
      const hide = el("button", "site-button quiet", "Delete");
      hide.type = "button";
      hide.addEventListener("click", () => {
        void queueAct(item.id, "delete", "Deleted by the fanbase author").then(() => loadQueue());
      });
      row.append(approve, hide);
      card.append(row);
      queueHost.append(card);
    }
  }
  if (reports.length > 0) {
    queueHost.append(el("h3", "public-review-heading", "Reported comments"));
    for (const report of reports) {
      const card = el("div", "community-card funbase-queue-item");
      const reason = report.reason === "nudity" ? "nudity or sexual content" : report.reason;
      card.append(el("p", "public-muted", `Reported for ${reason} · ${when(report.created_at)}`));
      if (report.comment) {
        card.append(el("p", "funbase-comment-body", report.comment.body));
        const row = el("div", "hero-actions");
        const hide = el("button", "site-button quiet", "Hide comment");
        hide.type = "button";
        hide.addEventListener("click", () => {
          void moderateFromQueue(report.comment?.id ?? "", "hide", "Reported: " + reason).then(() => loadQueue());
        });
        const remove = el("button", "site-button quiet", "Delete comment");
        remove.type = "button";
        remove.addEventListener("click", () => {
          void moderateFromQueue(report.comment?.id ?? "", "delete", "Reported: " + reason).then(() => loadQueue());
        });
        row.append(hide, remove);
        card.append(row);
      } else {
        card.append(el("p", "public-muted", "The comment is already gone."));
      }
      queueHost.append(card);
    }
  }
}

async function queueAct(commentId: string, action: string, reason: string): Promise<void> {
  const answer = await api(`/v1/funbase/comments/${encodeURIComponent(commentId)}/moderate`, { body: { action, reason } });
  if (!answer.ok) say(String(answer.data.error ?? "The comment could not be changed."), true);
  else say(action === "approve" ? "Comment approved." : "Comment deleted.");
}

async function moderateFromQueue(commentId: string, action: string, reason: string): Promise<void> {
  if (!commentId) return;
  const answer = await api(`/v1/funbase/comments/${encodeURIComponent(commentId)}/moderate`, { body: { action, reason } });
  if (!answer.ok) say(String(answer.data.error ?? "The comment could not be changed."), true);
  else say(action === "hide" ? "Comment hidden." : "Comment deleted.");
}

void load();
