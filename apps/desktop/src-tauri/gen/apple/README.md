# iOS project files

This folder holds the iOS part of Pagefold:

| Path | What it is |
| --- | --- |
| `project.yml` | The XcodeGen description of the Xcode project |
| `Pagefold_iOS/` | Info.plist and entitlements that XcodeGen writes and reads |
| `Sources/Pagefold/main.mm` | The entry point that starts the Rust app |
| `Assets.xcassets/` | The app icon |
| `LaunchScreen.storyboard` | The screen shown while the app starts |
| `Podfile`, `ExportOptions.plist` | Files that CocoaPods and the Tauri builder use |
| `Externals/`, `assets/` | Filled at build time with the Rust library and the web view |

The Xcode project itself (`.xcodeproj`) is written by XcodeGen on the Mac.
Xcode and the iOS tools cannot run on Linux, so this folder was prepared by hand
for the same layout that `cargo tauri ios init` makes. Running that command once
on the Mac fills in anything that is missing and is the safe choice.

The file types that Pagefold accepts, and the folder that the Files app shows,
are set in `../Info.ios.plist`. Tauri merges that file into the Info.plist of
the built app.
