// Types shared with the Rust side. The document model comes from lumcroft-core.

/// The old three kinds of face. The shelf keeps one of these for the terminal
/// reader, which has faces of its own, so it follows the chosen face.
export type FontFamily = "serif" | "sans" | "mono";
export type Alignment = "left" | "justified";
export type Theme = "light" | "sepia" | "dark" | "black";
/// How a page leaves the screen: slide, fade, or no animation at all.
export type Turn = "slide" | "fade" | "off";

export interface Settings {
  version: number;
  font_family: FontFamily;
  /// The id of the face in `fonts.json`, such as "literata".
  font: string;
  font_size: number;
  /// 300 to 800. A face with one weight keeps that weight.
  font_weight: number;
  line_height: number;
  /// The widest comfortable line, in pixels. The reader keeps it in a band.
  text_width: number;
  /// The space between the text and the left and right window edge, in pixels.
  page_margin: number;
  alignment: Alignment;
  hyphenation: boolean;
  /// Whitespace at the first line of a paragraph, in em. Zero means none.
  indent: number;
  /// Space between two paragraphs, in em.
  paragraph_spacing: number;
  /// Kept for an old settings file. The reader uses `indent`.
  paragraph_indent: boolean;
  theme: Theme;
  /// Seconds since the Unix epoch when the theme was chosen. The account
  /// keeps the newest theme across the website, the app and the terminal.
  theme_updated_at?: number;
  spread: boolean;
  /// The choice of page turn. Slide is the default.
  turn: Turn;
  /// Length of the turn in milliseconds. 0 turns pages at once.
  animation_ms: number;
  reduced_motion: boolean;
  page_turn_sound: boolean;
  /// Read pages that JavaScript builds through a reader service.
  reader_service: boolean;
  /// The chosen system voice, by its URI or its name. Empty means the system
  /// default voice.
  voice: string;
  /// Speed of the voice, from 0.5 to 3.0. Normal is 1.0.
  voice_speed: number;
  /// Pitch of the voice, from 0.5 to 2.0. Normal is 1.0.
  voice_pitch: number;
  /// The saved interface language code, or empty when the account has no
  /// choice yet. The interface still follows the system and local choice.
  language?: string;
  /// True when the reader shows this book in the target language.
  translate_book?: boolean;
  /// The target language code of the translation, or empty for the app
  /// display language.
  translate_target?: string;
  /// True when the translated page shows the original text again.
  show_original?: boolean;
}

/// One voice that the system gives the reader.
export interface SystemVoice {
  name: string;
  lang: string;
}

export interface ReadingPosition {
  chapter: number;
  page: number;
  percent: number;
}

export interface Cover {
  media_type: string;
  data_base64: string;
  /// A remote image for a saved web page. When present it is used before
  /// `data_base64`, so a page keeps its own picture without a local file.
  url?: string;
}

/// A bookmark on one page of a book. The shelf keeps it.
export interface PageMark {
  id: string;
  /// The part of the book, in reading order.
  section: number;
  /// The page inside that part, from 0.
  page: number;
  /// The chapter name at the time the mark was made.
  label: string;
}

export interface LibraryEntry {
  /// Stable id of the book on the shelf.
  id: string;
  path: string;
  title: string;
  author: string | null;
  cover: Cover | null;
  position: ReadingPosition;
  added_at: number;
  last_opened: number;
  /// Stars the reader gave the book, from 0.5 to 5, or nothing.
  rating: number | null;
  /// Ids of the collections that hold the book.
  collections: string[];
  /// True for a book that came from a watched folder.
  from_folder: boolean;
  /// True when the file in the watched folder is gone. The book stays.
  missing: boolean;
  /// The language of the chosen copy, such as the target of a translation.
  language?: string | null;
  /// The work this copy belongs to, shared by store editions, uploads and
  /// translated views.
  work_id?: string;
}

/// One copy of one work that the account keeps chosen.
export interface ChosenCopy {
  work: string;
  book: string;
  language: string | null;
  updated_at?: number;
}

/// One copy of a work that sits on the shelf, shown on the details screen.
export interface BookCopy {
  path: string;
  title: string;
  format: string;
  language: string | null;
  chosen: boolean;
}

/// One folder shortcut in the app's own folder picker.
export interface FolderPlace {
  name: string;
  path: string;
}

/// One watched folder and what the shelf found in it.
export interface WatchedFolderView {
  path: string;
  added_at: number;
  book_count: number;
  missing_count: number;
  file_types: string[];
}

/// One file a folder scan left out, with a plain reason.
export interface FolderSkip {
  path: string;
  name: string;
  reason: string;
}

/// The answer after a folder scan.
export interface FolderScanResult {
  added: number;
  updated: number;
  missing: number;
  skipped: FolderSkip[];
  watched: WatchedFolderView[];
  books: LibraryEntry[];
}

/// The folder page: whether this device can watch folders, its places and
/// the folders that are already watched.
export interface FolderState {
  supported: boolean;
  message: string;
  places: FolderPlace[];
  watched: WatchedFolderView[];
}

/// One folder in the app's own browse list.
export interface FolderBrowse {
  path: string;
  parent: string | null;
  folders: FolderPlace[];
}

/// One marked range of text in a book.
export interface Highlight {
  id: string;
  book: string;
  chapter: number;
  /// First block of the marked range.
  block: number;
  /// First character in the text of the chapter.
  start: number;
  end: number;
  text: string;
  /// Name of the colour, such as `yellow`.
  colour: string;
  created_at: number;
}

/// One note beside a marked range.
export interface Note {
  id: string;
  book: string;
  chapter: number;
  block: number;
  start: number;
  end: number;
  text: string;
  /// The highlight this note belongs to, when it has one.
  highlight: string | null;
  created_at: number;
}

/// A star rating and the short private note beside it.
export interface BookRating {
  stars: number;
  note: string;
}

/// One daily row of reading stats in the account.
export interface ReadingStatsDay {
  /// Local date, such as 2026-12-15.
  date: string;
  seconds: number;
  pages: number;
  books_finished: number;
}

/// One stretch of reading, kept by the shelf.
export interface ReadingSession {
  id: string;
  /// The book, by the path the app knows it by.
  path: string;
  title: string;
  /// Seconds since the Unix epoch.
  start: number;
  end: number;
  pages: number;
  words: number;
}

/// Everything the details screen shows about one book.
export interface BookDetails {
  path: string;
  title: string;
  author: string | null;
  cover: Cover | null;
  language: string | null;
  description: string | null;
  format: string;
  chapters: string[];
  /// Words in the whole book.
  words: number;
  /// Words in each chapter, in reading order.
  chapter_words: number[];
  chapter: string | null;
  position: ReadingPosition;
  added_at: number;
  last_read: number | null;
  stars: number;
  note: string;
  source_name: string | null;
  source_url: string | null;
  licence: string | null;
  licence_url: string | null;
  /// For a store book: copies of the work in the store and languages across
  /// Open Library editions.
  copies?: number;
  languages?: number;
  /// Copies of this work on the shelf, and which one is chosen.
  copies_list?: BookCopy[];
  chosen_copy?: string | null;
}

export type Style =
  | { kind: "bold" }
  | { kind: "italic" }
  | { kind: "code" }
  | { kind: "link"; href: string };

export interface Span {
  start: number;
  end: number;
  style: Style;
}

export interface StyledText {
  text: string;
  spans: Span[];
}

export interface ImageAsset {
  src: string;
  alt: string | null;
  media_type: string | null;
  data_base64?: string;
  note?: string;
}

export type Block =
  | { type: "heading"; level: number; content: StyledText }
  | { type: "paragraph"; content: StyledText }
  | { type: "list"; ordered: boolean; items: StyledText[] }
  | { type: "quote"; content: StyledText }
  | { type: "code"; language: string | null; text: string }
  | ({ type: "image" } & ImageAsset)
  | { type: "table"; header: StyledText[]; rows: StyledText[][] }
  | { type: "footnote"; label: string; content: StyledText }
  | { type: "divider" };

export interface Chapter {
  title: string | null;
  blocks: Block[];
}

export interface Source {
  kind: "path" | "url";
  path?: string;
  url?: string;
}

export interface Metadata {
  title: string | null;
  author: string | null;
  language: string | null;
  source: Source | null;
  cover: ImageAsset | null;
  fetched_at?: number | null;
  /// Set when a reader service read the page, such as "reader service".
  read_via?: string | null;
  /// The name of the site the page came from, when it is known.
  site?: string | null;
  /// The date the page gives for its publication, when it is present.
  published?: string | null;
  /// Number of pages in the source PDF, when the source has pages.
  page_count?: number | null;
  /// True when a PDF has no text layer and must be read as original pages.
  pdf_scanned?: boolean | null;
}

/// One fetched page for the browser screen: the reader document, whether the
/// main text was found, and the plain page to show when reader mode is off.
export interface FetchedPage {
  document: Document;
  readerFound: boolean;
  plain: Block[];
}

/// The shelf entry after Save to shelf, and whether it replaced a saved copy.
export interface SavedWebPage {
  entry: LibraryEntry;
  updated: boolean;
}

export interface Document {
  schema_version: number;
  metadata: Metadata;
  chapters: Chapter[];
}

export interface PhoneFile {
  path: string;
  name: string;
  modified: number;
}

export interface Collection {
  id: string;
  name: string;
  order: number;
}

/// Where the shelf keeps its data right now.
export interface StorageStatus {
  mode: "local_file" | "database";
  /// The file path, or the database host. Never a password.
  place: string;
  /// Why the local file is used instead of the database, when that happened.
  reason: string | null;
}

/// The look of the shelf, shared with the terminal, and where it lives.
export interface Appearance {
  theme: string;
  name: string;
  shelf_path: string;
  storage: StorageStatus;
  /// The same place in one sentence, such as "Local file on this Mac".
  storage_sentence: string;
}

/// One catalog book in the store.
export interface CatalogBook {
  id: string;
  source: string;
  source_id: string;
  title: string;
  authors: string[];
  language: string;
  licence: string;
  licence_url: string;
  source_url: string;
  download_url: string;
  cover_url: string | null;
  cover_licence: string;
  /// One of Fiction, Poetry, History, Philosophy, Travel, Science, Drama, or null.
  subject: string | null;
  /// Copies of the same work in the store index.
  copies?: number;
  /// Languages across Open Library editions, when it is known.
  languages?: number;
  /// The raw publisher book id (without the `pub-` store id prefix).
  publisher_book_id?: string | null;
  publisher_id?: string | null;
  publisher_name?: string | null;
  description?: string | null;
  price_pence?: number;
  is_free?: boolean;
  feedback_consent_reddit?: boolean;
  format?: string | null;
  word_count?: number;
  categories?: string[];
  tags?: string[];
  average_rating?: number;
  rating_count?: number;
  /// The short share code of a published Lumcroft book.
  share_code?: string | null;
  /// The pen name the author publishes under, when there is one.
  pen_name?: string | null;
  /// The series the work belongs to, when there is one.
  series_title?: string | null;
  series_url?: string | null;
  /// The author page on Lumcroft, when the author has a public slug.
  author_url?: string | null;
  worked_at?: string | null;
}

/// One series that a discovered book belongs to.
export interface DiscoverSeries {
  id: string;
  title: string;
  slug: string | null;
  position: number | null;
  url: string | null;
}

/// One approved publisher book as discovery returns it.
export interface DiscoverBook {
  id: string;
  title: string;
  author: string;
  pen_name: string | null;
  author_slug: string | null;
  author_url: string | null;
  work_id: string | null;
  work_slug: string | null;
  work_url: string | null;
  description: string | null;
  language: string | null;
  categories: string[];
  tags: string[];
  format: string;
  price_pence: number;
  list_price_pence: number;
  sale_price_pence: number | null;
  on_sale: boolean;
  is_free: boolean;
  cover_url: string | null;
  published_at: string | null;
  word_count: number;
  average_rating: number;
  rating_count: number;
  series: DiscoverSeries | null;
  sample_type?: string | null;
  sample_percent?: number | null;
  has_sample?: boolean;
  sample_title?: string | null;
  sample_url?: string | null;
  publisher_name?: string | null;
  share_code?: string | null;
  share_url?: string | null;
  match_score?: number;
  fair_score?: number;
  // Rich book page fields, present on /v1/discover/books/:id.
  verified?: boolean;
  preview?: { chapters?: Chapter[]; words?: number; total_words?: number; percent?: number } | null;
  sample?: { chapters?: Chapter[]; words?: number; total_words?: number; percent?: number } | null;
  owned?: boolean;
  can_read?: boolean;
  access?: string;
}

/// One page of discovery search.
export interface DiscoverSearchResult {
  books: DiscoverBook[];
  total: number;
  limit: number;
  offset: number;
  sort: string;
  query: string;
  category: string | null;
  tag: string | null;
  free_only: boolean;
  ranking: Record<string, unknown>;
}

/// The three home section spots. Each book is in at most one spot.
export interface DiscoverHome {
  new_releases: DiscoverBook[];
  fresh_voices: DiscoverBook[];
  hidden_gems: DiscoverBook[];
  categories?: { category: string; books: number }[];
  ranking?: Record<string, unknown>;
}

/// One book published by a Lumcroft publisher as its store page shows it.
export interface PublisherBookInfo {
  id: string;
  title: string;
  author: string;
  description: string;
  language: string;
  categories: string[];
  tags: string[];
  format: string;
  price_pence: number;
  is_free: boolean;
  feedback_consent_reddit: boolean;
  publisher_id: string;
  publisher_name: string;
  word_count: number;
  cover_url: string | null;
  preview: {
    chapters: Chapter[];
    words: number;
    total_words: number;
    percent: number;
  } | null;
  owned: boolean;
  can_read: boolean;
  average_rating: number;
  rating_count: number;
  status?: string;
  share_code?: string | null;
  share_url?: string | null;
}

/// One store book as its page shows it, with the shelf copies of the work.
export interface StoreBookDetails {
  book: CatalogBook;
  /// Copies of the same work in the store index.
  copies: number;
  /// Languages across Open Library editions.
  languages: number;
  /// True when at least one copy of the work is on the shelf.
  in_library: boolean;
  /// The chosen copy, or the first shelf copy when none is chosen yet.
  entry: LibraryEntry | null;
  chosen_copy: BookCopy | null;
  copies_list: BookCopy[];
  /// Set for a publisher book from the Lumcroft store.
  publisher?: PublisherBookInfo;
}

/// The Open Library description of one work.
export interface BookAbout {
  description: string | null;
  key: string | null;
  cached: boolean;
}

/// One real post about a book, from Reddit or the fallback source.
export interface ReaderTalkPost {
  title: string;
  subreddit: string;
  score: number;
  excerpt: string;
  date: string;
  url: string;
  translated: boolean;
  source: "reddit" | "hacker-news";
}

/// What readers say about one book in one language.
export interface ReaderTalk {
  posts: ReaderTalkPost[];
  source: "reddit" | "hacker-news" | "none";
  translated: boolean;
  cached: boolean;
  fetched_at: number;
}

/// One in-app notification of the signed in account.
export interface AppNotification {
  id: string;
  kind: string;
  tone: "positive" | "negative";
  title: string;
  body: string;
  link: string | null;
  read: boolean;
  read_at: string | null;
  created_at: string;
}

/// The notifications list and its unread count.
export interface NotificationList {
  unread: number;
  notifications: AppNotification[];
}

/// The answer of marking one notification or all of them read.
export interface NotificationReadResult {
  updated: number;
  unread: number;
}

/// What the store knows after one search.
export interface Catalog {
  books: CatalogBook[];
  offline: boolean;
  cached: boolean;
  fetched_at: number;
  notice: string | null;
}
