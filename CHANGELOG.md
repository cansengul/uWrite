# Changelog

User-visible changes to uWrite.

## [Unreleased]


## [1.7.0] - 2026-12-29

### Added
- Let users with verified uWrite accounts transfer MagicWrite data using a six-digit code sent to their previous email address; eligible accounts receive a one-time 7-day uMate Plus trial per MagicWrite account.
- Remember a started MagicWrite transfer on the uWrite account and reopen the transfer screen after signing in again.
- Let users send the transfer confirmation code to their uWrite address when it matches their MagicWrite email.
- Let users continue with Google directly from the MagicWrite transfer, sign-in, and registration screens.
- Let users edit saved paper colors and apply their background, line, and accent colors immediately.

### Changed
- Show the “Erstellt von Can Şengül” copyright notice on the landing page and in settings with an automatically updated current year.
- Display the landing page in the app's saved language or, when unset, in the browser's English or German language.
- Require a verified uWrite account before transferring MagicWrite data while keeping uWrite sign-in independent; the previous MagicWrite email can differ from the uWrite email.
- Refresh the sign-in headline to “Schreiben, als wärst du's.”
- Clarify the transfer entry point in sign-in and add a close button to the uWrite sign-in modal.
- Add email and lock icons to the sign-in and registration fields.
- Keep the sign-in modal's close button at the top-right of the whole modal in portrait layout.
- Prefill the MagicWrite transfer form with the signed-in uWrite email and make alternate addresses an optional text-link action.
- Place the quiet outlined MagicWrite transfer action as a full-width button below its sign-in notice, and keep the six-digit code entry clear.
- Align the account avatar and label to the left in the account pill and loading skeleton, and style the skeleton avatar to match the sync ring.
- Center the account name beside the avatar and refine the round avatar skeleton.
- Delete non-admin accounts immediately from the admin dashboard; keep cleanup running only when active background work must finish.
- Send support email notifications only when a message remains unread for three minutes.

### Fixed
- Explain transfer-code failures in plain language and suggest checking the MagicWrite email address.
- Make MagicWrite transfer confirmation-code emails send reliably.
- Keep MagicWrite transfer confirmation working when started from uWrite's newer domain.
- Prevent MagicWrite transfer sign-in requests from being handled as empty uMate chat messages.
- Allow MagicWrite transfer-code requests to work on local network addresses in Firefox.
- Give a clear wait-and-retry message when a transfer-code request is temporarily blocked.
- Use the correct sign-in configuration when requesting MagicWrite transfer codes.
- Ensure deleting an account manually also removes its associated support conversations.
- Keep unverified accounts blocked and automatically detect email verification after a page reload.
- Keep support message sending responsive on local network pages in browsers without secure-context UUID support.

## [1.6.2] - 2026-12-27

### Added
- Let admins delete user accounts from the dashboard while protecting accounts with an active admin address.

### Changed
- Match account-pill fallback avatars to the alias initials shown on offer pages, and surround them with a separated sync-status ring.

## [1.6.1] - 2026-12-27

### Fixed
- Make the first Google sign-in for existing MagicWrite users complete reliably and show the welcome offer.

## [1.6.0] - 2026-12-27

### Added
- Show every released update after the version previously installed, including updates skipped between versions.

### Fixed
- Include all required app files in the offline installation so account and update screens start reliably.
- Make the public release notes available in the app.

## [1.5.2] - 2026-12-27

### Fixed
- Improve app startup and offline update reliability.

## [1.5.1] - 2026-12-27

### Changed
- Improve account and handwriting synchronization reliability.

## [1.5.0] - 2026-12-27

### Added
- Let MagicWrite users bring their existing handwriting and preferences to uWrite when they first sign in.
- Offer eligible returning users a one-time uMate Plus trial with a clear in-app notice.
- Show a MagicWrite and uWrite transition notice in the account picker.
- Keep paper color and other writing preferences consistent across signed-in devices.

### Changed
- Require an explicit install choice before switching to an app update.

## [1.4.18] - 2026-12-27

### Changed
- Clarify plan offers, countdowns, and upgrade screens.
- Improve the layout and navigation of the standalone upgrade page.

## [1.4.3] - 2026-12-26

### Changed
- Group ballpoint, fountain, and brush pen settings in one tabbed menu.
- Keep separate stroke-width settings for each pen and make the controls easier to use.

## [1.4.1] - 2026-12-26

### Added
- Add fountain and brush pens with individual width and stabilization controls.
- Add Undo and Redo actions for document editing.
- Add direct HEX color entry to the shared color picker and custom paper colors.
- Introduce uMate Humanizer with clear sign-in and connection guidance.

### Changed
- Improve handwriting previews, paper templates, line spacing, and saved writing preferences.
- Keep chat history and attachments on the device.
- Make update installation and recovery easier to understand.
- Improve toolbar, menus, dialogs, and color controls on small screens.

### Fixed
- Improve smooth handwriting in PDF and Goodnotes exports.
- Fix missing characters and improve translations in settings and update screens.
- Resume interrupted writing assistance after reconnecting, without losing completed work.

## [1.4.0] - 2026-12-25

### Added
- Add dedicated paper and page-format menus with previews, color choices, and custom dimensions.
- Keep saved page-format and paper choices available from the writing toolbar.

### Changed
- Update the guided tour to explain the paper and page-size controls.

## [1.3.32] - 2026-12-19

### Added
- Add update settings with user-controlled notifications, manual checks, installation progress, and release notes.

### Fixed
- Improve layout, scrolling, and keyboard transitions in installed iOS apps.
- Fix guided-tour and text-editor transitions in installed apps.
- Hide the loading indicator before opening the Goodnotes share sheet.

## [1.2.2] - 2026-12-19

### Changed
- Consolidate update settings at the bottom of Settings and keep release notes easy to find.

## [1.2.0] - 2026-12-19

### Changed
- Move app update controls to a dedicated settings page.

## [1.1.0] - 2026-12-19

### Added
- Add update notifications, manual update checks, and installation progress.

### Changed
- Keep app updates waiting until the user chooses to install them.
