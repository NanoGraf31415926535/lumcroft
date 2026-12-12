# Pagefold: App Store and Google Play launch checklist

Pagefold is a document and e-book reader built with Tauri 2. It ships on iOS, Android, Windows and macOS.
It will add accounts (email and password, Sign in with Apple, Google, Microsoft) and connectors to cloud storage (Google Drive, OneDrive, iCloud Drive, Dropbox). The connectors read the user's own files.

All rules below were checked against the official pages on 12 December 2026. Each item has a link. Store rules change. Re-check the links before you submit.

---

## 1. Money and accounts

This table has only money and accounts. No other work is in it.

| Item | Cost | Billing | Needed for | Official link |
|---|---|---|---|---|
| Apple Developer Program, individual or sole proprietor | 99 USD | Per year | App Store, TestFlight, iCloud, Sign in with Apple | https://developer.apple.com/programs/whats-included |
| Apple Developer Program, organization | 99 USD | Per year | App Store under a company name. Also needs a D-U-N-S number | https://developer.apple.com/support/enrollment |
| Apple Developer Enterprise Program | 299 USD | Per year | Private internal apps only. Not for Pagefold | https://developer.apple.com/programs/enterprise |
| Google Play Console registration | 25 USD | Once | Google Play | https://support.google.com/googleplay/android-developer/answer/6112435 |
| Google Drive OAuth with restricted scopes, CASA security assessment | 499 to 6,000 USD | Per year, every year | Only if you use `drive.readonly` or `drive.metadata.readonly` | https://appdefensealliance.dev/casa/casa-start |
| Google Drive with `drive.file` only | 0 | none | Drive access to files the user picks | https://developers.google.com/workspace/drive/api/guides/api-specific-auth |
| Microsoft Graph and OneDrive app registration | 0 | none | OneDrive | https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app |
| Microsoft publisher verification | 0 | none | Optional. Helps work and school users consent | https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview |
| Dropbox app and production approval | 0 | none | Dropbox | https://www.dropbox.com/developers/reference/developer-guide |
| iCloud and CloudKit, private database | 0 | none | User data in the user's own iCloud. The user pays for storage | https://developer.apple.com/documentation/cloudkit/ckcontainer/privateclouddatabase |
| Mac hardware for iOS and macOS builds | about 1,000 USD and up | Once | Xcode 26 and the iOS 26 SDK | https://developer.apple.com/support/upcoming-requirements |
| Public web host for the privacy policy and support pages | small, varies | Per year | Both stores | see section 2.3 |

Accounts you must create before launch:

- Apple Developer Program membership. The Account Holder is one person.
- App Store Connect access. It comes with the membership.
- An App ID, plus an iCloud container if you ship iCloud Drive.
- Google Play Console account, with identity verification and one physical Android device registered.
- Google Cloud project, OAuth consent screen, and the Drive API enabled.
- Microsoft Entra app registration, multi-tenant plus personal accounts.
- Dropbox app in the App Console.
- A demo account with sample files, for both review teams.

Google Play one-time fee source: "There is a US$25 one-time registration fee." You must be 18 or older. Prepaid cards are refused.

You can request an Apple fee waiver if you are a nonprofit, an accredited school or a government body.
Link: https://developer.apple.com/support/fee-waiver

---

## 2. Apple App Store

### 2.1 Choose the account type first

A personal (individual) Apple account can:

- Publish free and paid apps on the App Store, under your own legal name.
- Use TestFlight, App Store Connect, Sign in with Apple, iCloud, CloudKit and push notifications.
- Use every normal capability. It is not a limited account.
- Transfer the app to an organization account later.

A personal Apple account cannot:

- Show a company name, trading name or brand as the seller. Apple states: "Do not enter an alias, nickname, or company name." Apps appear under your personal legal name.
- Enroll in the Apple Developer Enterprise Program. That program needs a legal entity and 100 or more employees.
- Skip the EU trader declaration. Apple publishes your address, phone and email on the product page in all 27 EU countries if you declare trader status. If you declare that you are not a trader, EU users see a notice that consumer protection rights do not apply.
- Submit apps in regulated fields as an individual. Guideline 5.1.1(ix) names banking, health, gambling, cannabis, air travel and crypto. A document reader is not in that list.

Links:
- Enrollment: https://developer.apple.com/help/account/membership/program-enrollment
- D-U-N-S requirement: https://developer.apple.com/help/account/membership/D-U-N-S
- EU trader requirements: https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements
- App transfer: https://developer.apple.com/help/app-store-connect/transfer-an-app/app-transfer-criteria

Practical choice for Pagefold: start as an individual. The 99 USD price is the same. Move to an organization before the seller name matters, and use app transfer, not a new app.

EU fees: since 1 October 2026, Apple uses one set of EU business terms. The Core Technology Fee is gone. A free app with no digital sales pays no commission and no per-install fee. Only the 99 USD membership applies.
Link: https://developer.apple.com/support/apps-in-the-eu

### 2.2 Rules that will hit this app

**Guideline 5.1.1, data collection and storage.** https://developer.apple.com/app-store/review/guidelines/#5.1.1

- 5.1.1(i): every app must link its privacy policy in the App Store Connect metadata and inside the app, in an easy to find place. The policy must say what data you collect, how you collect it, and every use of it. It must also say that any third party you share data with gives the same protection.
- 5.1.1(ii): ask permission before you collect. Write clear purpose strings. Let the user withdraw consent.
- 5.1.1(v): "If your app doesn't include significant account-based features, let people use it without a login." And: "If your app supports account creation, you must also offer account deletion within the app."

For Pagefold this means three things:

1. A local library that works with no account. The account adds sync and connectors. It does not gate reading.
2. A Delete Account button inside the app that deletes the whole account and its data, not just a deactivation.
3. No browser-only sign-up or delete flow.

Apple's own help page on deletion is strict. It says a web step is allowed only as a finish step, with a direct link. It also says deactivation alone is not enough, and that email or chat support flows are not allowed outside regulated industries.
Link: https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion

**Guideline 4.8, login services.** https://developer.apple.com/app-store/review/guidelines/#4.8

The rule: an app that uses a third-party or social login to create or authenticate the user's primary account "must also offer as an equivalent option another login service" with these features:

- it limits data collection to the user's name and email address;
- it lets users keep their email address private;
- it does not collect interactions with your app for advertising without consent.

So yes: if Pagefold offers Google or Microsoft login, it must also offer a login that meets those three points. Sign in with Apple is the standard answer.

Three exceptions in the guideline:

- The app uses only your own company's account system.
- The app is an alternative app marketplace, or comes from one, and uses that marketplace's login.
- The app uses a government or industry backed electronic ID.

Consequences for Pagefold:

- Email and password alone does not trigger 4.8. Your own account system is exempt.
- Adding Google or Microsoft login triggers it. Add Sign in with Apple in the same release.
- Put all four buttons on one screen, with the same size and style. "Equivalent option" means equal, not hidden in a menu.
- Sign in with Apple is free. It needs the Sign in with Apple capability and, for web or email relay, a Services ID.

Links:
- Sign in with Apple: https://developer.apple.com/sign-in-with-apple/
- Human interface guidance: https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple

**Guideline 4.2, minimum functionality.** https://developer.apple.com/app-store/review/guidelines/#4.2

The text: "Your app should include features, content, and UI that elevate it beyond a repackaged website. If your app is not particularly useful, unique, or 'app-like,' it doesn't belong on the App Store."

Related points:

- 4.2.2: apps should not be mostly marketing material, web clippings, content aggregators or "a collection of links".
- 4.2.3(i): the app must work on its own without another app.
- 4.2.7(e): "Thin clients for cloud-based apps are not appropriate for the App Store."

This is the main risk for a Tauri app. A Tauri app is a web view with a native shell. Reviewers treat it as a web view. Pagefold must show native value: offline library, local files, annotations, search, reading position sync, share sheet, drag and drop, and platform keyboard and gesture support.

**Reader apps and external purchase links.** https://developer.apple.com/app-store/review/guidelines/#3.1.3

- 3.1.3: apps in this section may not push another purchase method inside the app. The exception is the United States storefront, plus 3.1.1(a) and 3.1.3(a).
- 3.1.3(a): an app may let users open content or subscriptions they already bought, for magazines, newspapers, books, audio, music and video. Reader apps may offer free tier account creation and account management for existing customers. Developers "may apply for the External Link Account Entitlement" to put an informational link to their own website. The entitlement is not required for buttons and links on the United States storefront.
- 3.1.3(b): a multi-platform app may let users use content bought on another platform or on your website, as long as the same items are also sold as in-app purchase inside the app.

What this means for Pagefold:

- If you sell nothing, none of this applies. Ship free, or with no digital sales, and you skip the whole area.
- If you sell a subscription for cloud sync or fonts, sell it with in-app purchase on iOS. Do not put a "subscribe on our site" button in the app outside the US storefront.
- If you sell books or documents as a store, you are a reader app. You can then request the External Link Account Entitlement, with no in-app purchase on iOS while you use it.
- The US storefront is different. Since May 2025, guideline 3.1.1(a) and 3.1.3(a) allow buttons and external links in US apps. A court modified that order in December 2025 and the case is still moving. Check the current text before you rely on it.
- In the EU since 1 October 2026, reader apps may promote out-of-app offers on a separate page, with the External Purchases or Offers Entitlement. Check the current text in the reader apps support page.

Links:
- Reader apps support page: https://developer.apple.com/support/reader-apps/
- US guideline change, May 2025: https://developer.apple.com/news/?id=9txfddzf
- Entitlement request form: https://developer.apple.com/contact/request/external-link-account/

**Guideline 5.2.2, third party services.** https://developer.apple.com/app-store/review/guidelines/#5.2.2

If the app uses, accesses or displays content from a third-party service, you must be allowed to do so under that service's terms, and show proof on request. Your Drive, OneDrive, Dropbox and iCloud integrations must follow each provider's developer terms. Keep the API terms pages on file.

### 2.3 Apple paperwork

Work through this list in order. Most of it blocks submission.

- [ ] **Privacy policy URL.** Required for every app. It must be public, load with no login, and have no PDF. It must name Pagefold and the developer, give a privacy contact, list every data type, and describe retention and deletion.
  Link: https://developer.apple.com/help/app-store-connect/reference/app-information/app-privacy
- [ ] **Support URL.** Required. It must resolve to a real page with a real contact method. Review rejects placeholder or dead pages under 2.1(a).
  Link: https://developer.apple.com/app-store/review/guidelines/#2.1
- [ ] **App Privacy answers in App Store Connect.** Declare all data you or your partners collect, including through SDKs. For Pagefold the likely list is: email address, name, user ID, user content (the user's documents and annotations), and diagnostics if you add crash reporting. Most of it is "linked to you". Answer "no" for tracking unless you add advertising or cross-app tracking.
  Link: https://developer.apple.com/app-store/app-privacy-details
- [ ] **`PrivacyInfo.xcprivacy` privacy manifest.** Required in the app and in each bundled framework that uses a required reason API. App Store Connect refuses uploads that use a required reason API without a reason since 1 May 2024.
  Link: https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api
- [ ] **Reason codes for the APIs you use.** A reader normally needs these:

  | API category | Code to use | Why |
  |---|---|---|
  | User defaults | `CA92.1` | Store the app's own settings |
  | File timestamp | `C617.1` or `3B52.1` | Show file dates in the library, or read files the user opened |
  | Disk space | `E174.1` or `85F4.1` | Check space before a download, or show free space |
  | System boot time | `35F9.1` | Measure elapsed time only |
  | Active keyboards | `54BD.1` | Adjust the reading view to the keyboard |

  Source list: https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitypereasons
  Walkthrough: https://developer.apple.com/documentation/technotes/tn3183-adding-required-reason-api-entries-to-your-privacy-manifest
- [ ] **Third-party SDK manifests and signatures.** Apple keeps a list of about 86 common SDKs that must ship a privacy manifest, and a signature when delivered as a binary. Since 12 February 2025 a submission must contain valid manifests for a number of those SDKs. Check each iOS pod and Rust or Swift package you add.
  Link: https://developer.apple.com/support/third-party-SDK-requirements
- [ ] **Export compliance for encryption.** Answer the encryption question for every build. Set `ITSAppUsesNonExemptEncryption` to `NO` if the app only uses encryption built into the OS, such as HTTPS through the system network stack. That covers normal TLS calls to Drive, OneDrive and Dropbox. If you add your own encryption for stored documents, the answer changes and you may need a French declaration or a US CCATS. Apps that use exempt encryption may also have to file the US annual self-classification report.
  Link: https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations
  Documentation matrix: https://developer.apple.com/help/app-store-connect/reference/export-compliance-documentation-for-encryption
- [ ] **Age rating questionnaire.** Current ratings are 4+, 9+, 13+, 16+ and 18+. "Unrated" cannot be published. The new questionnaire asks about in-app controls, age assurance, unrestricted web access, user generated content, social media, messaging, advertising and mature themes. A reader that opens any web page in the app should answer "unrestricted web access" and expect 16+. A reader with no browser and no user sharing should land at 4+ or 9+.
  Link: https://developer.apple.com/help/app-store-connect/reference/age-ratings-values-and-definitions
- [ ] **Screenshots.** Upload 1 to 10 per device size, JPEG or PNG, with no alpha channel.
  Required sizes now: at least one iPhone with Dynamic Island, medium display class, at 1179x2556 or 1206x2622. Plus at least one iPad 13 inch screenshot at 2064x2752 or 2048x2732 if the app runs on iPad. App Store Connect scales down to smaller devices. The 6.9 inch class, 1320x2868, 1290x2796 or 1260x2736, is accepted but no longer the required one. Guideline 2.3.3 says screenshots must show the app in use, not a splash or a login screen.
  Link: https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications
- [ ] **App icon.** One 1024x1024 px square image for iOS, iPadOS and macOS. Supply it unmasked, with no pre-rounded corners, because the system applies the mask and the Liquid Glass effects. No transparency. A layered Icon Composer file gives better results on iOS 26 and later, but a flat bitmap is accepted.
  Link: https://developer.apple.com/design/human-interface-guidelines/app-icons
- [ ] **TestFlight.** Up to 100 internal testers and up to 10,000 external testers. A build lasts 90 days. External testing needs Beta App Review for the first build. Internal testing does not.
  Link: https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview
- [ ] **Demo account for review.** Guideline 2.1(a) requires it when the app has a login. Give a working account with a few sample documents, and turn on every backend service during review.
  Link: https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review
- [ ] **Toolchain floor.** Since 28 April 2026, uploads must be built with Xcode 26 or later and the iOS 26 SDK. Since 9 September 2026, uploaded iOS apps must target iOS 13 or later. Tauri's default deployment target is 15.0, so this is fine, but confirm your local Xcode.
  Link: https://developer.apple.com/support/upcoming-requirements

### 2.4 macOS on the Mac App Store

The Mac version needs more than the iOS build:

- [ ] App Sandbox entitlement, plus `com.apple.security.app-sandbox` and the application identifier entitlement.
- [ ] User selected file read and write entitlements, so the reader can open documents from disk.
- [ ] A Mac App Store provisioning profile, embedded in the bundle.
- [ ] Hardened runtime on. Tauri sets this by default.
- [ ] A `.pkg` signed with a Mac Installer Distribution certificate. App Store Connect does not take a bare `.app`.
- [ ] A category, for example Productivity or Books.

If you also ship outside the store: sign with a Developer ID certificate and notarize. Apple states that Developer ID signed software can use CloudKit and push notifications. Apple's capability matrix does not clearly confirm iCloud Documents for Developer ID builds, so test the iCloud Drive folder in a notarized build before you promise it.
Links:
- https://developer.apple.com/documentation/xcode/configuring-icloud-services
- https://developer.apple.com/developer-id
- https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution

---

## 3. Google Play

### 3.1 Account and first release gates

- [ ] Pay the one-time 25 USD fee.
  Link: https://support.google.com/googleplay/android-developer/answer/6112435
- [ ] Complete identity verification. Personal accounts verify name, address, phone and email. Keep the payment profile name the same as your ID.
  Link: https://support.google.com/googleplay/android-developer/answer/13628312
- [ ] Register one physical Android device through the Play Console mobile app. New personal accounts must do this before they can release.
  Link: https://support.google.com/googleplay/android-developer/answer/14316361
- [ ] **Closed testing rule.** A personal account created after 13 November 2023 must run a closed test with "a minimum of 12 testers who have been opted in continuously for at least 14 days" before it can apply for production access. Production stays locked until then. The production access review usually takes seven days or less. Fewer than 12 opted-in testers, or weak engagement, means more testing.
  Link: https://support.google.com/googleplay/android-developer/answer/14151465
- [ ] Register the package name for Android developer verification. Play apps are mostly auto-registered, but check the status. Verification enforcement starts for participating stores in Brazil, Indonesia, Singapore and Thailand from 30 September 2026, and globally in 2027.
  Link: https://developer.android.com/developer-verification

Plan for four weeks of closed testing before the launch date. 12 testers for 14 days is a hard wait, not a form.

### 3.2 Policy and store listing

- [ ] **Account deletion, both places.** If users can create an account in the app, you must offer deletion in the app and on a web page. Enter that web link in the dedicated field in Play Console and complete the data deletion questions in the Data safety form. Freezing an account is not enough.
  Link: https://support.google.com/googleplay/android-developer/answer/13327111
- [ ] **Data safety form.** Required for every app on any track except internal testing, even apps that collect nothing. Declare each data type, whether it is shared, whether it is encrypted in transit, and how users can request deletion. It must match the privacy policy. An automatic delete or anonymize within 90 days earns the deletion badge.
  Link: https://support.google.com/googleplay/android-developer/answer/10787469
- [ ] **Privacy policy.** Public, no geofencing, no PDF, not editable, clearly labelled, named for the app or developer, with a privacy contact. Link it in Play Console and inside the app.
  Link: https://support.google.com/googleplay/android-developer/answer/18977446
- [ ] **Target API level.** Since 31 August 2026, new apps and all updates must target Android 16, API level 36. The free extension ran to 1 November 2026 and has closed. An app already published needs API 35 to stay visible to new users on newer phones.
  Link: https://support.google.com/googleplay/android-developer/answer/11926878
- [ ] **16 KB memory pages.** Apps with native code that target Android 15 or higher must support 16 KB pages. Tauri ships Rust native libraries, so this applies to Pagefold. Updates without support cannot be released from 1 February 2027.
  Link: https://developer.android.com/guide/practices/page-sizes
- [ ] **Android App Bundle and Play App Signing.** New apps must upload an `.aab`, not an `.apk`. Enroll in Play App Signing on the first release. Keep your upload key safe: RSA 2048 bits or more, in a Java keystore. Google holds the app signing key.
  Links: https://support.google.com/googleplay/android-developer/answer/9844279 and https://support.google.com/googleplay/android-developer/answer/9842756
- [ ] **Content rating.** The IARC questionnaire is mandatory. No rating means no listing. Answer the questions about user interaction, sharing of personal information and digital purchases. Then keep the answers current.
  Link: https://support.google.com/googleplay/android-developer/answer/9859655
- [ ] **Target audience and content.** Mandatory for every app. Declare the age groups. For Pagefold, declare 13+ or 16+ and do not include children. If you include children, the full Families policy applies, with certified ads SDKs, a neutral age screen and data limits.
  Link: https://support.google.com/googleplay/android-developer/answer/9867159
- [ ] **App access declaration.** If content sits behind a login, give the reviewers working test credentials. Without them the review fails.
  Link: https://support.google.com/googleplay/android-developer/answer/15748846

### 3.3 Store listing assets

| Asset | Requirement |
|---|---|
| App name | 30 characters |
| Short description | 80 characters |
| Full description | 4,000 characters |
| App icon | 512x512 px, 32-bit PNG with alpha, 1,024 KB maximum, full square |
| Feature graphic | 1024x500 px, JPEG or 24-bit PNG, no alpha, required |
| Phone screenshots | At least 2 to publish, up to 8 per device type, JPEG or 24-bit PNG, 320 to 3,840 px per side, long side at most twice the short side |
| Screenshots for recommendation | 4 or more at 1080x1920 or 1920x1080 and larger |
| Preview video | Optional, a public or unlisted YouTube link, ads off |
| Tablet and Chromebook | Optional, 4 to 8 images, 1,080 to 7,680 px, 16:9 or 9:16 |

Link: https://support.google.com/googleplay/android-developer/answer/9866151

---

## 4. Cloud connectors and their real cost

| Provider | What you need | Gate | Cash cost | Lead time |
|---|---|---|---|---|
| Google Drive, `drive.file` | OAuth consent screen, Drive API, Google Picker | Brand verification only | 0 | 2 to 3 business days |
| Google Drive, `drive.readonly` or `drive.metadata.readonly` | Restricted scope | OAuth verification plus CASA security assessment, every year | 499 to 6,000 USD per year, set by the lab | Several weeks plus 1 to 4 weeks for the assessment |
| OneDrive, Microsoft Graph | Entra app registration, delegated `Files.Read` | None to ship. Publisher verification needed for smooth use by work accounts | 0 | Immediate |
| Dropbox | App Console app, scoped access, production approval | Review after 50 linked users, within 2 weeks | 0 | Days to weeks |
| iCloud Drive, CloudKit | iCloud container, iCloud Documents entitlement | Apple membership, entitlement grant | 0 (the user pays for storage) | Immediate |

### Google Drive

Scope classes, from Google's own table:

- `drive.file` is non-sensitive. It covers only files the user opens with Google Picker or files your app created.
- `drive.readonly` and `drive.metadata.readonly` are restricted. They need restricted scope verification and a security assessment.

Google's rule: "Every app that requests access to Google users' restricted data and has the ability to access data from or through a third-party server must go through a security assessment." Annual re-assessment is mandatory within 12 months of the Letter of Assessment date.
Links:
- Scopes: https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- Restricted scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- CASA: https://appdefensealliance.dev/casa/casa-start
- User Data Policy: https://developers.google.com/terms/api-services-user-data-policy

Cost and time, in practice:

- Google publishes no price. Labs set it. Current published lab prices run from about 499 USD for a self-assessment with lab verification, to about 3,000 USD standard, to 6,000 USD priority, plus 2,999 to 5,400 USD for the higher assurance tier.
- The assurance level is assigned by Google from your user count and scopes. You cannot pick it.
- Unverified apps are limited to 100 new users. There is a personal use exception for apps used only by people you know, and a Personal mode in Google Cloud that skips verification. Neither works for a public app.

Cheapest correct path for Pagefold: use Google Picker with `drive.file`. The user picks a folder or file once, and Pagefold keeps access to that file. You get no CASA bill, no yearly review, and a 2 to 3 day brand check. The cost is one worse screen: the user must pick files instead of browsing the whole Drive inside Pagefold.

Only ask for `drive.readonly` if browsing the whole Drive is a core feature. Then budget 3,000 to 6,000 USD a year, every year, and several weeks before launch.

### OneDrive and Microsoft Graph

- Registration is free in the Entra admin center. Choose "Accounts in any organizational directory and personal Microsoft accounts" so both work and school users and personal users can sign in.
- Ask for delegated `Files.Read` and `offline_access`. Do not ask for `Files.Read.All` or `Files.ReadWrite.All` unless you need them. Broader scopes get blocked by tenant consent policies.
- No verification is required to ship. But since 2020, multi-tenant apps that are not publisher verified and ask for more than basic profile get risk-based step-up consent. Work and school users then need an administrator, and see an unverified publisher warning. Personal Microsoft accounts can still consent.
- Publisher verification needs a verified Microsoft partner account linked to the app. It costs nothing but takes paperwork. Do it if you expect business users.

Links:
- https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app
- https://learn.microsoft.com/en-us/graph/permissions-reference
- https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview
- https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-risk-based-step-up-consent

### Dropbox

- Create the app in the App Console with scoped access. Choose App folder for least privilege, or Full Dropbox to browse everything.
- New apps start in development. Development apps link only your own account until you turn on additional users, then up to 500 Dropbox users.
- The real trigger: "once your app links 50 Dropbox users, you will have two weeks to apply for and receive production status approval." If you miss it, linking freezes until approval. Disconnecting users does not lift the freeze.
- Approval is free and checks least privilege scopes and branding rules. No published turnaround time.
- A document reader normally wants Full Dropbox access, because users keep books anywhere. Expect review questions about why.

Link: https://www.dropbox.com/developers/reference/developer-guide

### iCloud and iCloud Drive

- You need a paid Apple Developer Program membership, an iCloud container, and the iCloud capability.
- For user visible documents, use iCloud Documents with `com.apple.developer.icloud-services` and `com.apple.developer.ubiquity-container-identifiers`. That is what puts files in the user's iCloud Drive, which is what a reader wants. CloudKit is for records you manage, not for a file browser.
- CloudKit private database usage is free to you. It counts against the user's iCloud quota. You are "never billed for usage of a user's private database". The public database counts against your app quota.
- You may not charge users for access to iCloud. Apple's license terms forbid it.
- iCloud Drive as a connector on Android and Windows is different. There is no iCloud Drive API for third party apps on those platforms in the way Drive and OneDrive have one. On Windows you can read the local iCloud Drive folder if the user installed iCloud for Windows. On Android there is no path. Plan to omit iCloud on Android, or read it through the system file picker only.

Links:
- https://developer.apple.com/documentation/xcode/configuring-icloud-services
- https://developer.apple.com/documentation/cloudkit/ckcontainer/privateclouddatabase
- https://developer.apple.com/icloud/cloudkit

### The identity problem across all four

Four connectors plus four login methods is a lot of consent screens. Two things save you:

1. Use the system file pickers where you can. On iOS, the Files app already reaches iCloud Drive, and on Android the Storage Access Framework reaches Drive. Those need no OAuth app and no review.
2. Use each provider's own sign-in only for the connectors you really ship at launch. Start with Google Drive through Picker and OneDrive. Add Dropbox and iCloud after launch.

---

## 5. Tauri 2 store builds

### 5.1 What the config must set

`src-tauri/tauri.conf.json`:

```json
{
  "identifier": "com.yourteam.pagefold",
  "version": "1.0.0",
  "bundle": {
    "category": "Productivity",
    "iOS": {
      "minimumSystemVersion": "15.0",
      "developmentTeam": "TEAMID1234",
      "bundleVersion": "1"
    },
    "android": {
      "versionCode": 1000000,
      "minSdkVersion": 24
    },
    "macOS": {
      "minimumSystemVersion": "12.0",
      "entitlements": "./Entitlements.plist",
      "hardenedRuntime": true,
      "files": {
        "embedded.provisionprofile": "./Pagefold.provisionprofile"
      }
    }
  }
}
```

Rules:

- `identifier` must match the App ID in the Apple portal and the Bundle ID in App Store Connect, exactly. A mismatch fails the upload.
- `version` becomes the iOS short version and the Android version name.
- iOS build number: set `bundle.iOS.bundleVersion` or pass `--build-number` to `tauri ios build`.
- Android `versionCode` defaults to major times one million, plus minor times one thousand, plus patch. Set it yourself to keep control after 1.0.0.
- `developmentTeam` is required for iOS signing. You can also set the `APPLE_DEVELOPMENT_TEAM` environment variable.

Check the exact key names against the config reference for your Tauri version: https://v2.tauri.app/reference/config/

### 5.2 iOS build and sign

What you need:

- A Mac with Xcode 26 or later.
- An Apple Distribution certificate. Not Apple Development, not a development profile.
- An App Store provisioning profile for the App ID, not ad hoc and not development.
- An App Store Connect API key with the Admin role, for automated upload.
- The App Store Connect app record, created before the first upload.

Steps:

```bash
npm run tauri ios init
npm run tauri ios build -- --export-method app-store-connect
```

The IPA lands in `src-tauri/gen/apple/build/arm64/<AppName>.ipa`.

Upload with Xcode Organizer, Transporter, or:

```bash
xcrun altool --upload-app --type ios --file "<path>.ipa" \
  --apiKey "$APPLE_API_KEY_ID" --apiIssuer "$APPLE_API_ISSUER"
```

Notes:

- `src-tauri/gen/apple/` is generated from `project.yml`. Do not edit the Xcode project by hand. Change `project.yml`, or the Tauri config, then re-run `ios init`.
- Do not edit the generated `Info.plist` for release settings you need to keep. Use the `infoPlist` merge in the Tauri config instead.
- For CI, export the certificate as `.p12` and set `IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD` and `IOS_MOBILE_PROVISION` as base64 secrets. Keep them out of the repo.

Links:
- https://v2.tauri.app/distribute/sign/ios
- https://v2.tauri.app/distribute/app-store
- https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds

### 5.3 Android build and sign

What you need:

- A keystore you create once and never lose. If you lose it before Play App Signing is enrolled, you cannot update the app.
- The upload key registered with Play App Signing on the first release.
- Android SDK with API 36 build tools.

Create the keystore:

```bash
keytool -genkey -v -keystore ~/pagefold-upload.jks \
  -keyalg RSA -keysize 2048 -validity 10000 -alias upload
```

Add `src-tauri/gen/android/keystore.properties`, and keep it out of git:

```
password=<password>
keyAlias=upload
storeFile=/absolute/path/pagefold-upload.jks
```

Wire it in `src-tauri/gen/android/app/build.gradle.kts`: read the properties file in `signingConfigs`, then set `signingConfig = signingConfigs.getByName("release")` in the release build type.

Build:

```bash
npm run tauri android build -- --aab
```

The bundle lands at `src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab`.

Then upload the first `.aab` by hand in Play Console. That upload registers the package name and the signing key. Tauri has no Play publishing command.

Links:
- https://v2.tauri.app/distribute/sign/android
- https://v2.tauri.app/distribute/google-play

### 5.4 macOS build

```bash
npm run tauri build -- --no-bundle
npm run tauri bundle -- --bundles app --config src-tauri/tauri.appstore.conf.json
xcrun productbuild --sign "Mac Installer Distribution: Your Name (TEAMID)" \
  --component "target/release/bundle/macos/Pagefold.app" /Applications Pagefold.pkg
xcrun altool --upload-app --type macos --file Pagefold.pkg \
  --apiKey "$APPLE_API_KEY_ID" --apiIssuer "$APPLE_API_ISSUER"
```

Keep an App Store only overlay config, so normal builds do not need the embedded profile.

### 5.5 Windows, for completeness

Tauri produces an MSI or an NSIS setup file, not an MSIX. The Microsoft Store needs an MSIX. Either wrap the installer with the MSIX Packaging Tool, or ship the signed installer from your own site. Sign it with an Authenticode certificate, or Windows SmartScreen warns users.

### 5.6 Tauri limits that affect review

- The updater plugin does not work on mobile, and should not be used there. The stores handle updates.
- Some plugins are desktop only, such as tray, global shortcut and multi-window. Check each plugin's platform row before you use it.
- The web view differs per platform: WKWebView on iOS and macOS, Android System WebView on Android, WebView2 on Windows. Test on one cheap Android phone, not only an emulator.
- ITMS-91053 is the common upload warning. It means a required reason API is missing from a privacy manifest. Add the entries from section 2.3.
- A Tauri app can look like a website in a frame. That is a 4.2 risk. Section 6 covers it.

---

## 6. What gets a reader app rejected, and the cheapest correct fix

| Rejection | Why it happens | Cheapest correct fix |
|---|---|---|
| 4.2 minimum functionality | The app is a web view around a file list | Ship offline reading, annotations, search, position sync and the share sheet. Show these in the screenshots. |
| 4.8 login services | Google and Microsoft login without Sign in with Apple | Add Sign in with Apple in the same release, same screen, same size |
| 5.1.1(v) account deletion | Delete only by email, or only on the website | One button in Settings, with a confirm step and real deletion |
| 2.1 incomplete | Review cannot get past the login screen, or the backend is off | Demo account in the review notes, service live during review |
| 5.1.1(i) privacy | Privacy policy missing in the app, or it does not list the connector data | One page listing account data, file metadata, file content, and each provider |
| 3.1.1 purchase links | "Subscribe on our site" inside the iOS app | Remove it outside the US storefront, or use in-app purchase |
| 5.2.2 third party terms | Connector use that breaks a provider's terms | Keep the terms on file and ask for the narrowest scope |
| 2.3.3 screenshots | Only splash or login images | Show the reading view with a real document |
| 4.2.6 templates | The build looks like a stock template | Distinct UI, app specific onboarding, own branding |
| 5.1.2 data use | Sending document content to a server without consent | Process locally by default. Ask before any upload. |

The pattern: most rejections for a reader come from the account system and from looking too thin. Both are cheap to fix before submission and expensive to fix after a rejection, because each appeal costs a review cycle of days to weeks.

---

## 7. Blocks launch versus can wait

### Blocks launch

- In-app account deletion, done and tested.
- Sign in with Apple, if Google or Microsoft login ships.
- Privacy policy URL, live and linked in the app and in both consoles.
- App Privacy answers, the privacy manifest with reason codes, and the Google Data safety form.
- The Play Console account deletion web URL, live.
- A signed iOS build with an App Store profile, and a signed AAB that targets API 36.
- 12 testers for 14 continuous days on a closed track, for a new personal Play account.
- A demo account for both review teams.
- Store listing assets at the required sizes.
- One policy page per connector that lists the scopes you ask for.

### Can wait

- Dropbox production approval. It only triggers at 50 linked users.
- Microsoft publisher verification. Only work and school accounts care.
- The Google Drive restricted scope and CASA. Only needed for whole Drive browsing.
- iPad specific layouts, if the iPhone layout already runs on iPad.
- Localization beyond English.
- Previews and promo video.
- A Microsoft Store MSIX build.
- CloudKit public database features.
- Subscriptions and in-app purchase. Adding them later is easier than removing a purchase link later.

---

## 8. The three items that block launch

1. **Account deletion inside the app, plus Sign in with Apple next to Google and Microsoft login.** Apple requires both (4.8 and 5.1.1(v)), and Google requires deletion in the app and on the web. Without them the build fails review, no matter how good the reader is.

2. **A signed build that the stores accept.** That means an Apple Distribution certificate with an App Store provisioning profile, an Xcode 26 toolchain, and a Play AAB that targets API 36 with Play App Signing enrolled. Then 12 testers for 14 continuous days before Play production opens.

3. **The privacy paperwork, live and consistent.** The privacy policy URL, the App Privacy answers, `PrivacyInfo.xcprivacy` with reason codes, the Data safety form, and the deletion URL. All five must agree with each other. Reviewers check the app against them.

## 9. The three items that cost the most money

1. **The Google Drive security assessment, if you use a restricted scope.** 499 to 6,000 USD a year, every year, for as long as the app exists, plus weeks of lead time. The alternative, `drive.file` with Google Picker, costs nothing and removes this line for good.

2. **The Mac you need for iOS and macOS builds.** About 1,000 USD and up, once, plus a Xcode upgrade every year. You cannot build a signed iOS app without it, and a cloud Mac rents for a monthly fee instead.

3. **The Apple Developer Program at 99 USD a year, forever.** Small next to the others, but it never stops, and it is the only way to keep the app listed, keep TestFlight working and keep iCloud and Sign in with Apple alive.

The Google Play 25 USD fee is one time and does not matter. The real Play cost is time: four weeks of closed testing before you can publish.
