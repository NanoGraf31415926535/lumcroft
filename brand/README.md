# The Lumcroft brand

Two approved pictures. Every icon in the app and the web build comes from them.
Nothing is redrawn, and there is no added text, glow, shadow or gradient.

| File | What it is |
| --- | --- |
| `app-icon.png` | The app picture: a cream open book with one page turning, an amber edge and brown leather behind. 1024 by 1024. |
| `logo-mark.png` | The logo mark: a cream page with a folded amber corner on flat brown. 1024 by 1024. |

## Where the copies live

| Place | Sizes |
| --- | --- |
| `apps/desktop/src-tauri/icons/` | `32x32.png`, `128x128.png`, `128x128@2x.png`, `256x256.png`, `512x512.png`, `icon-1024.png`, `icon.png` (512), `icon.icns`, `icon.ico`. `tauri.conf.json` names all of them except `icon-1024.png`. |
| `apps/desktop/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/` | `AppIcon-1024.png`, the one picture the iOS set asks for. |
| `apps/desktop/public/icons/` | `favicon-32.png`, `favicon-48.png`, `apple-touch-icon.png` (180), `icon-192.png`, `icon-512.png`, `icon-maskable-192.png`, `icon-maskable-512.png`, `logo-mark.png` (64, for the site header and the share picture). |
| `apps/desktop/public/social.png` | The share picture, 1200 by 630: the book on the left panel and the page on the right panel. |

## The share picture

`apps/desktop/public/social.png` is served at `https://pagefold-23p.pages.dev/social.png`. `apps/desktop/web.html` sets it twice, as `og:image` and as `twitter:image`, and both are that full address, because a share card needs a full address and not a path.

## The brown

`#61341f` is the brown at the edge of the app picture. It is the theme colour in
`web.html` and in `manifest.webmanifest`.

## How the files were made

- Each icon is the picture scaled with Lanczos, centred, and written as a palette
  PNG. The leather is fine grain, so a plain PNG of the 1024 picture is over a
  megabyte; the palette keeps the same picture in 185 KB or less.
- Tauri reads every icon in `bundle.icon` and refuses one that is not RGBA. The
  PNGs in that list are RGBA. `icon-1024.png` is not in the list: Tauri does not
  need it, the app stores take it, and a palette PNG with no alpha is the only
  way to keep that picture under 200 KB. The iOS 1024 picture is the same kind.
- The `.icns` holds the picture at 16, 32, 64, 128 and 256. The `.ico` holds it
  up to 256. Both stay under 200 KB.
- The book sits inside the middle 70% of the square on its own. That is why the
  rounded corner of iOS and the circle mask of a phone home screen cut only
  brown, never the book. The maskable icons are the same picture, not a padded
  copy on a flat fill: a second brown next to the brown of the leather shows a
  seam.
- Every icon is under 200 KB and the whole set is under 1 MB.
