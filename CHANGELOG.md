# Changelog

User-visible changes to uWrite.

## [Unreleased]


## [1.6.7] - 2026-12-27

- Keep account deletion in progress if the app is closed and notify verified users when it finishes.
- Fix an error that could appear while signing in with an existing handwriting profile.
- Avoid repeating a completed profile transfer on later sign-ins.

## [1.6.6] - 2026-12-27

### Fixed
- Complete the first Google sign-in for existing MagicWrite users and show eligible welcome offers.
- Show eligible email-based users their welcome offer after their uWrite email is verified.

## [1.6.5] - 2026-12-27

### Fixed
- Show the install prompt after skipping the welcome tutorial.
- Keep the welcome dialog dismissed after the user skips it.

## [1.6.4] - 2026-12-27

### Fixed
- Restore the app install dialog in browsers that support PWA installation.

## [1.6.3] - 2026-12-27

### Fixed
- Show the uWrite logo in the welcome screen.

## [1.6.2] - 2026-12-27

### Fixed
- Recover app startup when a mobile browser removes cached app files.
- Make the update recovery action install the ready app version reliably.

## [1.6.1] - 2026-12-27

### Fixed
- Allow installing a pending app update after a hard reload is used to recover startup.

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
