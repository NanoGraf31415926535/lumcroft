# Lumcroft competitor study

Feature parity study for Lumcroft, a reader for documents and e-books.
Built with Rust and Tauri 2. Targets: iOS, Android, Windows, macOS and a command line tool.

All pages were checked on 12 December 2026.
Prices are the list prices on that day.
"Not confirmed" means the maker's pages did not state it.

Lumcroft facts in this document come from the product brief, not from a shipped build.
The brief says Lumcroft opens 27 kinds of file, including EPUB, PDF, Kindle files, Office files, comics, subtitles and plain text.
The brief also says Lumcroft will get accounts, cloud storage connectors, an in-app browser with a reader mode, a home, settings and themes page, and a store of free open source books.

## 1. iPhone and iPad

### Apple Books

- Formats: EPUB and PDF. Audiobooks from the Apple store.
- Platform: iPhone, iPad, Mac, Apple Vision Pro. Not Android.
- Price: free. No subscription.
- Strongest features: store and library in one app, iCloud sync of position and notes, collections, reading goals, PDF markup.
- Links: [Apple Books](https://www.apple.com/apple-books/), [reading in the Books app](https://support.apple.com/en-us/108759), [PDF support](https://support.apple.com/guide/iphone/read-pdfs-iphab2193d5/ios), [iCloud sync](https://support.apple.com/guide/icloud/what-you-can-do-with-icloud-and-books-mmbebdb94de8/1.0/icloud/1.0)
- Note: Apple Books is not available in all countries ([Apple](https://support.apple.com/en-us/108759)).

### Yomu

- Formats: EPUB, MOBI and PRC, Kindle files (AZW, AZW3, KF8), PDF, comics (CBZ, CBR). DRM free only.
- Platform: iPhone, iPad, Mac.
- Price: free download with in-app purchases. The maker does not show the Pro price. A third party review lists Pro at 7.99 US dollars, price not confirmed on the maker site ([Yomu media kit](https://www.yomu-reader.com/media-kit)).
- Strongest features: calm design, iCloud library and note sync, import from Dropbox, Google Drive, OneDrive, OPDS and Calibre.
- Links: [Yomu](https://www.yomu-reader.com/), [App Store](https://apps.apple.com/app/yomu/id562211012), [FAQ](https://www.yomu-reader.com/support/faq)

### KyBook 3

- Formats: EPUB, PDF, MOBI and AZW3, DjVu, FB2, comics (CBR, CBZ, CBT), audiobooks (MP3, M4A, M4B), TXT, RTF. DRM free only.
- Platform: iPhone and iPad. The store lists Mac on Apple silicon, not verified for macOS.
- Price: free download. Sync needs a subscription, Pro is a one-time purchase. Prices not shown on the maker site, not confirmed.
- Strongest features: OPDS catalogs including Tor, many cloud drives, annotation export, PDF reflow.
- Links: [KyBook](http://kybook-reader.com/), [App Store](https://apps.apple.com/us/app/kybook-3-ebook-reader/id1348198785)
- Note: the maker's last release note is from 2019 ([KyBook changelog](http://kybook-reader.com/changelog.html)).

### MapleRead

- Formats: EPUB; PDF in the SE edition. DRM free, no password.
- Platform: iPhone and iPad.
- Price: SE 8.99 US dollars, one time ([App Store](https://apps.apple.com/us/app/mapleread-se/id860169741)). The maker says there is no subscription ([MapleRead overview](https://www.maplepop.com/web/mr/overview.php)). Prices for CE and CX are not on the maker page, not confirmed.
- Strongest features: generated audiobooks with voices in over 40 languages, listen and read in sync, built-in library server, word lookup and sentence translation, split view with a second MapleRead app.
- Links: [MapleRead](https://www.maplepop.com/), [overview](https://www.maplepop.com/web/mr/overview.php)

### Marvin 3

- Formats: EPUB, plus CBX and CBR comics, per the maker's feature list.
- Platform: iPhone and iPad.
- Price: was a paid app. No price today: the app is no longer sold.
- Strongest features: deep typography control, Calibre connection, text to speech, karaoke speed reading, Bluetooth keyboard and remote commands, reading statistics.
- Links: [maker page](http://www.appstafarian.com/marvin.html), [TeleRead on the release](https://teleread.com/appstafarian-releases-marvin-3-a-worthy-successor-to-both-marvin-and-gerty)
- Note: the app is gone from the App Store. Two third party pages say it was pulled around 2024 and stopped working on early iOS 26 ([JustRead](https://justread.app/en/posts/marvin-3-in-2026-still-working), [BookShelves](https://getbookshelves.app/alternatives/marvin)). This is not confirmed by the maker.

### FBReader

- Formats: EPUB and EPUB 3, FB2, MOBI, RTF, Word DOC, plain text, CBZ, CBR, CB7. No PDF, DjVu or DOCX. Opens Readium LCP protected EPUB.
- Platform: iOS, Android, Windows, macOS, Linux, Chrome OS.
- Price: free. A paid premium edition exists, price not confirmed.
- Strongest features: own fast rendering engine, many platforms, LCP support, text to speech.
- Links: [FBReader](https://fbreader.org/), [Windows format list](https://fbreader.org/en/windows)
- Note: FBReader is not open source since 2015 ([FBReader](https://fbreader.org/)).

### PocketBook

- Formats: 26 book and audio formats, including EPUB, PDF with Adobe DRM, DjVu, FB2, MOBI, DOCX, RTF, TXT, CHM, HTML, CBZ, CBR, CBT, MP3, M4B.
- Platform: iOS, Android.
- Price: free. No ads. In-app purchases are books.
- Strongest features: free PocketBook Cloud sync of position and notes, DRM and LCP support, text to speech, dictionaries, comics and manga mode, built-in store with free books.
- Links: [PocketBook Reader](https://pocketbook.ch/en-ch/app), [App Store](https://apps.apple.com/us/app/pocketbook-reader/id805488884), [Google Play](https://play.google.com/store/apps/details?id=com.obreey.reader)

### Kindle

- Formats: Kindle store books, and your own PDF, DOC, DOCX, TXT, RTF, HTML, EPUB and images through Send to Kindle.
- Platform: iOS, Android, Mac, Windows, web, Kindle devices.
- Price: free. Books and subscriptions cost extra.
- Strongest features: the largest store, Whispersync across devices, X-Ray, Word Wise, built-in dictionary, read and listen with Audible.
- Links: [Kindle for iOS](https://apps.apple.com/us/app/amazon-kindle-reading-app/id302584613), [Google Play](https://play.google.com/store/apps/details?id=com.amazon.kindle), [Send to Kindle](https://www.amazon.com/sendtokindle)

## 2. Android

### Moon+ Reader Pro

- Formats: EPUB, PDF, DjVu, AZW3, MOBI, FB2, PRC, CHM, CBZ, CBR, UMD, DOCX, ODT, RTF, TXT, HTML, MHT, Markdown, WEBP, files in RAR and ZIP, OPDS catalogs.
- Platform: Android.
- Price: 11.99 US dollars, one time ([Google Play](https://play.google.com/store/apps/details?id=com.flyersoft.moonreaderp)). The free app has ads.
- Strongest features: deepest display settings, text to speech, PDF annotation, sync through Dropbox or WebDAV, many themes, Bluetooth key control.
- Links: [Moon+ Reader](https://moondownload.com/download.html), [Google Play](https://play.google.com/store/apps/details?id=com.flyersoft.moonreaderp)

### ReadEra

- Formats: EPUB, MOBI, AZW3, FB2, PDF, DjVu, DOC, DOCX, RTF, ODT, TXT, CBR, CBZ, CHM, files inside ZIP and RAR.
- Platform: Android and iOS.
- Price: free, no ads, no account. Premium is 14.99 US dollars, one time ([Google Play](https://play.google.com/store/apps/details?id=org.readera.premium)).
- Strongest features: free and ad free, very wide format list, PDF margin crop, collections and reading lists, quotes in one place in Premium.
- Links: [ReadEra](https://readera.org/), [ReadEra Premium](https://readera.org/premium)

### Librera

- Formats: PDF, EPUB, MOBI, DjVu, FB2, TXT, RTF, AZW, AZW3, HTML, CBZ, CBR.
- Platform: Android.
- Price: free with ads, Pro edition paid. Price not confirmed.
- Strongest features: heavy customisation, folder scanning, musician mode with hands free auto scroll.
- Links: [Librera](https://librera.mobi/)

### FBReader

See the iPhone section. It is the same app on Android.

### KOReader

- Formats: PDF, DjVu, XPS, CBZ, CBT, EPUB, FB2, MOBI, DOC and DOCX, RTF, HTML, CHM, TXT, Markdown, PDB, plus files in ZIP.
- Platform: Android, Kindle, Kobo, PocketBook, reMarkable, Cervantes, Linux desktop.
- Price: free, open source under AGPL-3.0. No paid edition.
- Strongest features: PDF crop and reflow, OCR on scanned pages, dictionary lookup, progress sync service, built for e-ink speed, fine typesetting.
- Links: [KOReader on GitHub](https://github.com/koreader/koreader), [user guide](https://koreader.rocks/user_guide/en.html)

### Aquile Reader

- Formats: EPUB, PDF, CBR, CBZ.
- Platform: Android and Windows.
- Price: free download, some features paid ([Aquile](https://www.aquilereader.in/)). The Microsoft Store price is not confirmed.
- Strongest features: sync between Windows and Android, text to speech, two column layout, 35 or more fonts including OpenDyslexic, built-in catalogs with over 50,000 free books.
- Links: [Aquile Reader](https://www.aquilereader.in/), [Google Play](https://play.google.com/store/apps/details?id=com.optimiliastudios.aquilereader)

## 3. Desktop and cross platform

### Calibre

- Formats: input AZW, AZW3, AZW4, CBZ, CBR, CB7, CBC, CHM, DJVU, DOCX, EPUB, FB2, HTML, HTMLZ, KEPUB, LIT, LRF, MOBI, ODT, PDF, PRC, PDB, PML, RB, RTF, SNB, TCR, TXT, TXTZ. Converts between them.
- Platform: Windows, macOS, Linux.
- Price: free, open source.
- Strongest features: library manager, conversion, metadata download, content server, book editor, news download.
- Links: [calibre](https://calibre-ebook.com/), [format list](https://manual.calibre-ebook.com/faq.html)

### Thorium Reader

- Formats: EPUB, fixed layout EPUB, PDF, CBZ comics, audiobooks (MP3, M4A, M4B, FLAC, WAV, AAC), LCP protected books.
- Platform: Windows, macOS, Linux, and iOS or iPadOS 26 and later.
- Price: free, open source, no ads, no account.
- Strongest features: built for accessibility and dyslexia, screen reader support, Readium engine, LCP, annotations and read aloud.
- Links: [EDRLab](https://www.edrlab.org/software/thorium-reader), [Thorium Reader](https://www.thoriumreader.com/)

### SumatraPDF

- Formats: PDF, EPUB, MOBI and Kindle files, FB2, LIT, PDB, TXT, Markdown, RTF, CBZ, CBR, CBT, CB7, DjVu, XPS, CHM, images, archives of images.
- Platform: Windows only.
- Price: free, open source.
- Strongest features: very fast start, small size, portable mode from a USB drive, keyboard shortcuts, themes.
- Links: [SumatraPDF](https://www.sumatrapdfreader.org/), [supported formats](https://www.sumatrapdfreader.org/docs/Supported-document-formats)

### Okular

- Formats: PDF, EPUB, DjVu, Markdown, images, CBR and CBZ, plus PS, DVI, XPS, FB2, CHM and others.
- Platform: Linux, Windows, macOS.
- Price: free, open source.
- Strongest features: annotations, selection and magnifier modes, format breadth, sidebar with contents and bookmarks.
- Links: [Okular](https://okular.kde.org/), [KDE app page](https://apps.kde.org/okular)

### Koodo Reader

- Formats: over 30, including EPUB, PDF, MOBI, AZW3, AZW, TXT, FB2, CHM, UMD, DOCX, DOC, RTF, Markdown, HTML, CBZ, CBR, CBT, CB7, PPTX, XPS, DjVu, OFD, CAJ.
- Platform: Windows, macOS, Linux, Android, iOS, web.
- Price: free. Pro is 4.99 US dollars per year ([Koodo pricing](https://koodoreader.com/en/pricing)).
- Strongest features: sync across all platforms through cloud storage or WebDAV, AI translation and dictionary, natural voice text to speech, comics with right to left pages.
- Links: [Koodo Reader](https://www.koodoreader.com/), [format list](https://koodoreader.com/en/document/library/formats)

### Foliate

- Formats: EPUB, MOBI, AZW and AZW3, FB2, CBZ, PDF.
- Platform: Linux.
- Price: free, open source under GPL-3.0.
- Strongest features: paginated or scrolled view, Wiktionary and Wikipedia lookup, Google Translate, text to speech through Speech Dispatcher, right to left and vertical text, annotations stored as JSON.
- Links: [Foliate](https://johnfactotum.github.io/foliate), [GitHub](https://github.com/johnfactotum/foliate)

### Zotero

- Formats: PDF, EPUB, webpage snapshots.
- Platform: Windows, macOS, Linux, iOS, Android.
- Price: free.
- Strongest features: highlights and notes linked to citations, group libraries, Read Aloud in version 9, sync between devices.
- Links: [Zotero](https://www.zotero.org/), [PDF reader documentation](https://www.zotero.org/support/pdf_reader), [Zotero 9 notes](https://www.zotero.org/blog)

### Readwise Reader

- Formats: PDF, EPUB, articles, newsletters, RSS, YouTube, X threads.
- Platform: web, iOS, Android, Mac, Windows, browser extensions.
- Price: Reader only 7.99 US dollars per month billed yearly. Reader plus Highlights 9.99 per month billed yearly ([Readwise pricing](https://readwise.io/pricing/reader)).
- Strongest features: read it later inbox, web highlighting, Ghostreader AI for definitions, translation and summaries, text to speech, keyboard based reading.
- Links: [Readwise Reader](https://readwise.io/reader), [pricing](https://readwise.io/pricing/reader), [docs](https://docs.readwise.io/reader)

### Omnivore

- Formats: web articles, PDFs, EPUBs.
- Platform: self-hosted web app only.
- Price: free, open source. The hosted cloud service was closed in November 2024 ([Omnivore GitHub](https://github.com/omnivore-app/omnivore)).
- Strongest features: open source read it later with highlights and a public API, per its project page.
- Links: [Omnivore GitHub](https://github.com/omnivore-app/omnivore)

### Instapaper

- Formats: web pages, PDFs in Premium.
- Platform: iOS, Android, web, Kindle and Kobo e-readers.
- Price: free. Premium is 5.99 US dollars per month or 59.99 per year ([Instapaper Premium](https://www.instapaper.com/premium)).
- Strongest features: clean text view, offline reading, text to speech playlists, speed reading, folders, full text search in Premium.
- Links: [Instapaper](https://instapaper.com/), [Premium](https://www.instapaper.com/premium)

### Pocket

- Status: closed. Mozilla phased out the app and the extensions. The site now shows only a farewell notice ([Pocket](https://getpocket.com/)).
- Formats: web pages.
- Platform: was iOS, Android, web, macOS.
- Price: was free.
- Strongest features: one click save, clean reading view, recommendations.
- Note: the exact shutdown date is not confirmed on the page.

## 4. Feature matrix

Y means yes and the maker's page states it.
P means partial, limited, or only in some formats or paid editions.
N means no, or the maker's pages do not list it.
PF is Lumcroft. Lumcroft marks come from the product brief. A "no" for Lumcroft means the brief does not list the feature. It may still exist.

| Feature | PF | Apple | Kindle | Yomu | KyBook | PocketBook | Moon+ | ReadEra | KOReader | Calibre | Thorium | Koodo | Readwise | Instapaper | Zotero |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Library and collections | P | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Reading position sync | N | Y | Y | Y | P | Y | Y | P | Y | P | N | Y | Y | Y | Y |
| Highlights and notes | N | Y | Y | Y | Y | Y | Y | Y | Y | P | Y | Y | Y | Y | Y |
| Search inside a book | N | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | P | Y |
| Dictionary and translation | N | P | Y | P | Y | Y | Y | P | Y | N | P | Y | Y | N | N |
| Text to speech | N | P | P | N | Y | Y | Y | P | P | Y | Y | Y | Y | Y | Y |
| Fonts, themes, dark mode | P | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Page turn animation | N | N | P | P | Y | P | Y | P | N | P | P | P | N | N | N |
| Two page and scroll layout | N | P | Y | Y | Y | P | Y | Y | Y | Y | Y | Y | P | N | P |
| PDF reflow or crop | N | N | N | N | Y | Y | Y | Y | Y | Y | P | Y | N | N | N |
| Comic and manga mode, right to left | N | N | P | P | P | Y | P | N | P | P | P | Y | N | N | N |
| Web page to reader mode | P | N | N | N | N | N | N | N | N | N | N | N | Y | Y | P |
| Save a page for later | N | N | N | N | N | N | N | N | N | N | N | N | Y | Y | P |
| Cloud storage import | N | P | N | Y | Y | P | Y | P | P | P | N | Y | P | N | N |
| Cloud sync between devices | N | Y | Y | Y | Y | Y | Y | P | Y | P | N | Y | Y | Y | Y |
| Free open source book store | P | P | P | Y | Y | Y | Y | N | Y | P | Y | N | N | N | N |
| Text selection and share | N | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| Accessibility | N | Y | P | P | P | P | P | P | P | Y | Y | P | P | P | P |
| Keyboard and gamepad paging | N | P | N | P | Y | N | P | N | Y | Y | Y | P | Y | N | P |

Sources for the matrix are the maker and store pages linked in sections 1 to 3.
Two examples: Koodo's comic right to left support is on its [format page](https://koodoreader.com/en/document/library/formats). Thorium's accessibility work is on the [EDRLab page](https://www.edrlab.org/software/thorium-reader).

## 5. Where Lumcroft stands

### Where Lumcroft already wins

1. File types. The brief says 27 kinds of file. That is more than any app in this study except Calibre and Koodo. Several apps stop at EPUB and PDF, or at six formats.
2. One code base on all four main platforms plus a command line tool. Most apps here cover one platform family. Yomu and MapleRead are Apple only. Moon+ and ReadEra are mobile first. SumatraPDF is Windows only. Foliate is Linux only.
3. Subtitles and Office files in a reading app. Almost no competitor lists subtitles. ReadEra and Moon+ open Word files, and few others do.
4. Rust and Tauri 2. This is a technical choice. It is not a user feature, and no competitor claim can be compared. Keep it out of marketing claims.

### Where Lumcroft is level

1. Fonts, themes and dark mode. Every competitor has this. Lumcroft has a planned settings and themes page.
2. Free book store. Six competitors already offer a free catalog or OPDS access (PocketBook, Moon+, KyBook, KOReader, Thorium, Yomu). A store is expected, not a differentiator.
3. Web page to reader mode. Only Readwise Reader and Instapaper do it well, and Lumcroft plans it. That puts Lumcroft level with the two leaders, not ahead.
4. Cloud storage connectors. Planned. Four apps already import from cloud drives, and more read OPDS.

### The work list, ranked by how many competitors have the feature

The count is the number of the 14 competitor apps in the matrix with Y. Partial support is in brackets.

1. Text selection and share: 14. Every app has it. (1 partial: none)
2. Search inside a book: 13. Instapaper is partial.
3. Highlights and notes: 13. Calibre is partial.
4. Cloud sync between devices: 11. ReadEra and Calibre are partial.
5. Reading position sync: 10. KyBook, ReadEra and Calibre are partial.
6. Text to speech: 9. Apple, Kindle, ReadEra and KOReader are partial.
7. Two page and scroll layout: 9. Apple, PocketBook, Readwise and Zotero are partial.
8. Dictionary and translation: 7. Apple, Yomu, ReadEra and Thorium are partial.
9. PDF reflow or crop: 7. Thorium is partial.
10. Free open source book store: 6. Apple, Kindle and Calibre are partial. Lumcroft marks this as planned.
11. Keyboard and gamepad paging: 5. Apple, Yomu, Moon+, Koodo and Zotero are partial.
12. Cloud storage import: 4. Six apps are partial. Lumcroft marks this as planned.
13. Accessibility: 3. Eleven apps are partial. This is a low count of full support, and a real risk on both stores.
14. Comic and manga mode with right to left: 2. Six apps are partial.
15. Web page to reader mode: 2. Zotero is partial. Lumcroft marks this as planned.
16. Save a page for later: 2. Zotero is partial.
17. Page turn animation: 2. Seven apps are partial.

Library and collections is not in this list. Lumcroft is marked partial, because it must have a library to show files, and the brief does not name collections.

## 6. What reviewers reject or complain about

### App Store rules that hit readers

- Payment rules. Apple requires in-app purchase for digital content and services used in the app ([guideline 3.1.1](https://developer.apple.com/app-store/review/guidelines)). Reader apps can apply for the External Link Account Entitlement to link to their own site for account creation, but then they must not offer in-app purchases on iOS or iPadOS ([Apple](https://developer.apple.com/support/reader-apps)).
- Kindle lived with this for years. The iOS app had no way to buy a book until a United States court order, and then only a "Get Book" button that opens the browser ([Ars Technica](https://arstechnica.com/apple/2025/05/for-the-first-time-ever-amazon-kindle-users-on-ios-can-tap-a-button-to-buy-books)).
- Minimum functionality. Apple says an app that is "simply a book" belongs in Apple Books, and apps that are a repackaged website can be refused ([guideline 4.2](https://developer.apple.com/app-store/review/guidelines)).
- Account deletion. An app with account creation must let people delete the account inside the app ([Apple 5.1.1(v)](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion)).
- Rejections for payment and account flows in reader style apps are common and documented ([Docebo help](https://help.docebo.com/hc/en-us/articles/4638824048274-Addressing-Branded-Mobile-App-Rejections-by-Apple-App-Store), [AppSubmit](https://appsubmit.io/rejections/apple-guideline-3-1-3-reader-apps)).

### Google Play

No reader specific rejection case was found in the sources checked. That is not confirmed as "no problem". Google Play applies its own payments policy, and one guide says digital goods must use Google Play billing ([worldwincoder](https://worldwincoder.com/blog/app-store-rejection-reasons)).

### Complaints users make about reader apps

- Abandoned apps break on new systems. Marvin 3 users report it stopped launching on early iOS 26, and some report partial recovery later ([BookShelves](https://getbookshelves.app/alternatives/marvin)). KyBook 3's last release note is from 2019 ([KyBook](http://kybook-reader.com/changelog.html)).
- Sync that is paid or missing. KyBook needs a subscription for sync ([App Store](https://apps.apple.com/us/app/kybook-3-ebook-reader/id1348198785)). ReadEra sync needs Premium ([ReadEra Premium](https://readera.org/premium)).
- Too many settings. Moon+ Reader and Librera are often described as deep but hard to set up ([Aurora Reader](https://aurorareader.com/blog/best-ebook-reader-android)).
- Weak libraries in otherwise good readers. Aquile is criticised for simple library management without categories, and for some sync problems ([eBookJunkies](https://ebookjunkies.org/en/guides/ebook-reader-software-windows)).
- Region limits. Apple Books is not available in every country ([Apple](https://support.apple.com/en-us/108759)).

### What a new reader app should avoid

1. A paywall that hides sync. Free local reading plus paid sync is a common complaint. Say in the store listing what sync costs.
2. A store that points to your own checkout on iOS without the reader entitlement, or with in-app purchase while using the entitlement.
3. An account that cannot be deleted in the app.
4. An app that looks like a website wrapper. The in-app browser must add reader mode, not only load a page.
5. A promise of support for DRM. Every app here that works today opens only DRM free files. Say that clearly.
6. Silent abandonment. Publish a release history and a support address, since reviewers and users check both.

## 7. The free book store

Lumcroft plans a store of free open source books. Four public catalogs are relevant.

### Project Gutenberg

- Catalog: over 70,000 free ebooks, most in the United States public domain.
- Terms: the site is for human users only. Automated access to the main site can be blocked ([terms of use](https://gutenberg.org/policy/terms_of_use.html)).
- OPDS rules: every app that uses the feed must send a user agent with a contact address. It must make no more requests than a browser would. High volume apps should download the catalog and host their own feed ([terms of use](https://gutenberg.org/policy/terms_of_use.html)).
- Deep links: link to the book landing page, not to files. If you need a file link, host your own copy ([terms of use](https://gutenberg.org/policy/terms_of_use.html)).
- Trademark: verbatim copies only. Commercial use of the name needs royalties ([license](https://www.gutenberg.org/policy/license), [permission how-to](https://gutenberg.org/policy/permission)).
- Machine readable catalog: daily XML and CSV files, and the robot access policy ([offline catalogs](https://www.gutenberg.org/ebooks/offline_catalogs.html), [robot access](https://www.gutenberg.org/policy/robot_access.html)).
- Fit for Lumcroft: good, if Lumcroft sends a contactable user agent, caches, and hosts its own feed. The trademark rules are the main risk for a commercial app.

### Standard Ebooks

- Catalog: carefully edited public domain ebooks. The project dedicates its own work to the public domain with CC0 ([about](https://standardebooks.org/about)).
- Terms: the maker says outright that its feeds are for ereading apps: "We offer several ebook feeds that you can use in your ereading app to browse, search, and download from our catalog" ([feeds](https://standardebooks.org/feeds)).
- OPDS: a public OPDS 1.2 feed at https://standardebooks.org/feeds/opds, and OPDS 2.0 with the right Accept header. New release feeds are open to all. Other feeds need Patrons Circle membership ([feeds](https://standardebooks.org/feeds)).
- License: CC0 for the ebook files ([about](https://standardebooks.org/about)).
- Fit for Lumcroft: the best fit. The files are free of copyright claims in the United States, the OPDS feed exists for apps, and the maker invites reader apps to use it.

### Open Library

- Catalog: book metadata for a very large catalog, with lending and reading through the Internet Archive.
- Terms: the APIs are for human centered discovery, not as a data backend for third party services. Bulk data needs the monthly dumps ([APIs](https://openlibrary.org/developers/api)).
- Limits: one request per second, or three with a user agent and email. Register the app. Do not use it as the backend of a high traffic commercial service ([APIs](https://openlibrary.org/developers/api)).
- Fit for Lumcroft: good for metadata and covers, not as a book file source. The service is run by the Internet Archive, whose terms allow access for scholarship and research and do not grant redistribution of the collections ([Internet Archive terms](https://archive.org/about/terms.php)).

### Internet Archive

- Catalog: scanned books, many still in copyright, plus public domain texts.
- Terms: access is at no cost, "granted for scholarship and research purposes only". Users must limit use to noninfringing or fair use ([Internet Archive terms](https://archive.org/about/terms.php)).
- Fit for Lumcroft: not a safe base for a store. Some items are free, but the terms do not support shipping the collection inside an app.

### Safest first choice

Use Standard Ebooks first.
The files are dedicated to the public domain with CC0.
The maker publishes an OPDS feed and says it is for ereading apps.
No royalty or trademark condition applies to the books themselves.
Ask about a Patrons Circle membership or a sponsorship before you pull the full catalog, because the general feeds are for members ([Standard Ebooks feeds](https://standardebooks.org/feeds)).

Use Project Gutenberg second, through its own OPDS feed or a hosted copy of its catalog, with a contactable user agent and a page limit per search.
Do not scrape gutenberg.org.
Do not use the Project Gutenberg name in marketing without checking the trademark rules.

## 8. Answer

The five most common features that Lumcroft is missing, counted from the matrix:

1. Text selection and share (14 of 14 competitors).
2. Search inside a book (13).
3. Highlights and notes (13).
4. Cloud sync between devices (11).
5. Reading position sync (10).

Next in line: text to speech (9), two page and scroll layout (9), dictionary and translation (7), PDF reflow or crop (7).

The safest catalog to use first is Standard Ebooks. Its ebooks are CC0, and its OPDS feed is published for use in reading apps.
